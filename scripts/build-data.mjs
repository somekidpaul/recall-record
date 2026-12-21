/**
 * Build-time data pipeline for The Recall Record.
 *
 * Fetches the full CPSC recall corpus once, reduces it to a small JSON the site
 * ships as a static asset, and asserts the result is sane before writing.
 *
 * Source: https://www.saferproducts.gov/RestWebServices/Recall?format=json
 * License: US Government public domain (see data.gov catalog entry for the
 * SaferProducts API). No key, no auth, no rate limit observed.
 *
 * METHODOLOGY NOTE, and this is the load-bearing part of the whole project:
 *
 * The CPSC `Retailers` field is not a list of retailer names. It is a single
 * prose sentence per recall describing where and when the product was sold and
 * for how much. Example, verbatim:
 *
 *   "Online at Amazon.com from August 2024 through April 2026 for about $140."
 *
 * So every retailer figure here is "share of recalls whose retailer description
 * MENTIONS X". It is NOT "share of recalls for products sold at X". Those are
 * different claims and the site must never conflate them.
 *
 * Field is populated on 99.4% to 100% of records in every year since 2015, so
 * the denominator is honest. Verified before this file was written.
 */

import { writeFile, readFile, mkdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withRetry, fetchCorpus } from './with-retry.mjs'
import { API, REMEDY_TAGS, assertSane, build, cleanUrl } from './figures.mjs'
import { oneIn } from './headline.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RAW = join(ROOT, 'data', 'cpsc-recalls.json')
const OUT = join(ROOT, 'src', 'data', 'recalls.json')
const SITE = 'https://recallrecord.com'

async function loadRaw() {
  try {
    const s = await stat(RAW)
    const ageHours = (Date.now() - s.mtimeMs) / 36e5
    if (ageHours < 24) {
      console.log(`  using cached raw data (${ageHours.toFixed(1)}h old)`)
      return JSON.parse(await readFile(RAW, 'utf8'))
    }
  } catch {
    // no cache, fall through to fetch
  }

  console.log(`  fetching ${API}`)
  const t0 = Date.now()
  /*
   * Retry the fetch, because the body has to actually be the recall array and
   * the API intermittently answers with something else. During the 2026-08-28/29
   * outage it returned a 404 one day and a 200 wrapping an error object the next,
   * and on 2026-12-18 it answered the scheduled run with a 200 and a one-element
   * array. fetchCorpus throws on each of those (the same messages this raised
   * before the logic moved into with-retry.mjs), and withRetry treats the throw
   * as a transient blip: a few attempts with backoff, so a glitch that clears in
   * seconds heals inside this run instead of mailing a red failure. A real,
   * sustained outage still exhausts the attempts, rethrows the last error, and
   * fails the build closed, which keeps the last good data live and lets the next
   * scheduled run catch up. That outcome is unchanged; only the paging is.
   */
  const json = await withRetry(() => fetchCorpus(API), {
    attempts: 4,
    delaysMs: [15000, 30000, 60000],
    onRetry: (err, n, total) =>
      console.log(`  attempt ${n}/${total} did not return the corpus (${String(err?.message ?? err).slice(0, 90)}); backing off`),
  })
  console.log(`  fetched ${json.length} recalls in ${((Date.now() - t0) / 1000).toFixed(1)}s`)

  await mkdir(dirname(RAW), { recursive: true })
  await writeFile(RAW, JSON.stringify(json))
  return json
}
/* Read before write, so `previous` is the total the site is currently serving.
   Absent on a first build or a clean checkout, and the guard skips rather than
   inventing a baseline. */
const previousTotal = await readFile(OUT, 'utf8').then(
  (t) => JSON.parse(t).corpusTotal,
  () => null,
)

const raw = await loadRaw()
/* The day the feed was fetched. A recall dated after it is a typo until that day
   comes. The tests read the same file's time, so they count the same recalls. */
const fetchedOn = new Date((await stat(RAW)).mtimeMs).toISOString().slice(0, 10)
const data = build(raw, fetchedOn)
assertSane(data, previousTotal)

await mkdir(dirname(OUT), { recursive: true })
await writeFile(OUT, JSON.stringify(data, null, 2))

// Same figures, served as a downloadable file. If someone wants to check the
// numbers or reuse them, they should not have to scrape the page to do it.
const PUB = join(ROOT, 'public', 'recall-data.json')
await mkdir(dirname(PUB), { recursive: true })
await writeFile(PUB, JSON.stringify(data, null, 2))

/* CSV as well as JSON. "Download the figures" usually means a spreadsheet, and
   a journalist or researcher should not need a parser to check the numbers. */
/* The origin split ships in the download too. A reader who wants to check the
   second finding should not have to re-derive it from the raw feed when the
   page is asking them to believe it. */
const cols = ['year', 'recalls', 'amazon', 'amazonOnly', 'amazonOnlyCount',
  'walmart', 'target', 'homeDepot', 'ebay', 'soldOnline',
  'chinaAmazonOnly', 'chinaOthers', 'originCoverage']
const csvRow = (label, d) => [
  label, d.recalls, d.retailers.amazon, d.amazonOnly, d.amazonOnlyCount,
  d.retailers.walmart, d.retailers.target, d.retailers.homeDepot,
  d.retailers.ebay, d.online.mid,
  d.origin?.soleChina ?? '', d.origin?.restChina ?? '', d.origin?.coverage ?? '',
].join(',')
/* The last row is the 12 month window, labelled with its own dates as an ISO
   interval so nobody mistakes it for a calendar year in a spreadsheet. */
const csv = [
  cols.join(','),
  ...data.series.map((d) => csvRow(d.year, d)),
  csvRow(`${data.now.from}/${data.now.to}`, data.now),
].join('\n')
await writeFile(join(ROOT, 'public', 'recall-data.csv'), csv + '\n')

/**
 * SEARCH INDEX for /check, shipped as its own file and fetched on demand.
 *
 * WHICH FIELDS, and this was measured rather than guessed. Searching product
 * names alone returns ZERO results for "button battery", a hazard that kills
 * children, when three recalls exist. It also returns zero for "drowning"
 * against 100, and two for "tip-over" against 118. Product names are written
 * as catalogue entries ("Laziza Dressers"), so the hazard almost never appears
 * in them.
 *
 * Adding the notice title and the hazard closes nearly all of that gap.
 * Measured across a dozen realistic consumer queries, Description on top of
 * those adds only a few percent more while nearly doubling the payload, so it
 * is left out. The title arrives for free inside the URL slug, see below.
 *
 * WHICH YEARS: all of them, back to 1973. Trimming to 2005 would have saved
 * about 150KB and silently dropped 2,900 recalls. Old recalls are the ones that
 * matter most here, because the products people are unsure about are the
 * hand-me-down crib and the garage-sale heater.
 *
 * NOT BUNDLED. This never loads with the page. It is fetched when someone
 * first focuses the search field, so the essay costs nothing to read.
 */
const URL_PREFIX = 'https://www.cpsc.gov/Recalls/'
const clean = (s) =>
  (s ?? '').replace(/<[^>]*>/g, ' ').replace(/&#?\w+;/g, ' ').replace(/\s+/g, ' ').trim()

const searchIndex = raw
  .filter((r) => /^\d{4}/.test(r.RecallDate ?? ''))
  .sort((a, b) => (b.RecallDate ?? '').localeCompare(a.RecallDate ?? ''))
  .map((r) => {
    const url = cleanUrl(r.URL)
    /*
     * NO TITLE FIELD, and it is not an omission.
     *
     * A CPSC recall URL is the notice title slugified:
     *   2026/A2batt-Recalls-EEMB-Lithium-Coin-Battery-Chargers-Due-to-Risk-...
     * The URL has to ship anyway so results can link out, so shipping the
     * title beside it was paying twice for the same words. Dropping it cut the
     * payload 20%.
     *
     * The catch was punctuation: the slug turns "Fisher-Price" into
     * "Fisher Price", so a hyphenated query lost 63% of its hits. Normalising
     * punctuation to spaces on BOTH the haystack and the query fixes that and
     * is an improvement in its own right, since "tip-over" and "tip over" now
     * both return 191 where they used to return 123 and 82. Measured after the
     * change, the worst remaining loss is 3% on very broad hazard words.
     */
    const row = {
      n: (r.Products ?? []).map((p) => p.Name).filter(Boolean).join(' | ').slice(0, 110),
      /* 260, not 150. The hazard is the payload of a search result, and it is
         what the expanded row shows in full. Median hazard length is 118 and
         the 90th percentile is 261, so this holds nine in ten complete for
         29KB. The old 150 cut most of them mid-sentence. */
      h: (r.Hazards ?? []).map((x) => clean(x.Name)).join('; ').slice(0, 260),
      y: (r.RecallDate ?? '').slice(0, 10),
      u: url.startsWith(URL_PREFIX) ? url.slice(URL_PREFIX.length) : url,
    }
    // Present on only ~3.5% of recent recalls, but where it exists it is the
    // one identifier that can confirm the exact item, so it is worth the bytes.
    const upcs = (r.ProductUPCs ?? []).map((x) => x?.UPC).filter(Boolean)
    if (upcs.length) row.c = upcs.join(' ')

    /**
     * THE REMEDY TAG, not the remedy prose, and the difference is the payload.
     *
     * Someone who finds their own product in this list needs to know what to do
     * about it, and until now the page told them the hazard and nothing else.
     * The full instruction lives in `Remedies` and is genuinely useful, but it
     * runs a 300-character median across the whole corpus, which is megabytes
     * before compression. That is four times the entire current index to serve
     * a field most searches never read.
     *
     * `RemedyOptions` is the same fact in one word (Refund, Repair, Replace),
     * so the index carries the word and the expanded row links to the notice
     * for the detail. The full prose IS shipped for the twenty records on the
     * essay and /check lists, where it costs nothing.
     *
     * Filtered against a known set, because the field is not clean: one 2020+
     * record has the entire remedy paragraph stuffed into it and another just
     * says "R".
     */
    const opt = (r.RemedyOptions ?? [])
      .map((o) => (typeof o === 'string' ? o : o?.Option))
      .find((o) => REMEDY_TAGS.has(o))
    if (opt) row.o = opt
    return row
  })

await writeFile(
  join(ROOT, 'public', 'search-index.json'),
  JSON.stringify({ prefix: URL_PREFIX, rows: searchIndex }),
)

/**
 * PRODUCT PHOTOGRAPHS, in their own file and loaded later than everything else.
 *
 * A search result should be able to open the same way a row in the biggest-
 * recalls list opens, photograph included. Putting the image path in the search
 * index costs 100KB compressed, which would undo the work that just took the
 * index from 858KB to 676KB on the wire.
 *
 * So they ship separately, as an array parallel to the index and in the same
 * order, and nothing fetches it until someone actually opens a product. Most
 * people who search never open one, and they never pay for this. It compresses
 * to about 93KB because the paths share a long common prefix.
 *
 * An empty string means CPSC published no photograph for that recall, which is
 * true of roughly a sixth of the corpus.
 */
const IMAGE_PREFIX = 'https://www.cpsc.gov/'

/**
 * CPSC does not spell its own host one way, and only stripping the canonical
 * form left 138 rows holding a whole absolute URL. The page then built
 * `prefix + value` and requested
 * `https://www.cpsc.gov/http://www.cpsc.gov/Global/Images/...`, a guaranteed
 * 404, so those recalls showed "Loading the photograph…" and never resolved.
 *
 * 136 of the 138 were `http://` as well, which a browser blocks as mixed
 * content on an https page, so folding them in here fixes a second failure at
 * the same time by promoting them to the https host.
 *
 * Ordered longest-first so `https://cpsc.gov/` cannot shadow the www form. One
 * row in the corpus points at recalls.justia.com, a genuinely different host,
 * and it is left absolute on purpose; the renderer detects that case.
 */
const IMAGE_HOSTS = ['https://www.cpsc.gov/', 'http://www.cpsc.gov/', 'https://cpsc.gov/', 'http://cpsc.gov/']
await writeFile(
  join(ROOT, 'public', 'search-images.json'),
  JSON.stringify({
    prefix: IMAGE_PREFIX,
    i: raw
      .filter((r) => /^\d{4}/.test(r.RecallDate ?? ''))
      .sort((a, b) => (b.RecallDate ?? '').localeCompare(a.RecallDate ?? ''))
      .map((r) => {
        const u = (r.Images ?? [])[0]?.URL
        if (!u) return ''
        const host = IMAGE_HOSTS.find((h) => u.startsWith(h))
        return host ? u.slice(host.length) : u
      }),
  }),
)

/* The sitemap is generated, not hand-written. It was static, and the weekly
   workflow staged it expecting a change, so its lastmod would have frozen at
   the date it was first written while the data underneath kept moving. A
   sitemap that lies about freshness is worse than no sitemap. */
await writeFile(
  join(ROOT, 'public', 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE}/</loc>
    <lastmod>${data.newestRecallDate}</lastmod>
    <changefreq>weekly</changefreq>
  </url>
  <url>
    <loc>${SITE}/check</loc>
    <lastmod>${data.newestRecallDate}</lastmod>
    <changefreq>weekly</changefreq>
  </url>
  <url>
    <loc>${SITE}/method</loc>
    <lastmod>${data.newestRecallDate}</lastmod>
    <changefreq>weekly</changefreq>
  </url>
</urlset>
`,
)
await writeFile(join(ROOT, 'public', 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`)

/* The share-card alt text carries live figures, so it was hand-written and it
   drifted: it still said 61.2% a week after the chart had moved to 60.9%. Every
   other number on this page is computed, and this one had no business being the
   exception. Generated from the same series the chart draws.

   A silent no-op would recreate the original bug, so a miss is fatal. */
{
  const f = data.series[0]
  const l = data.now
  const alt =
    `A line chart showing the share of US consumer product recalls that name Amazon as ` +
    `the only store, rising from ${f.amazonOnly}% in ${f.year} to ${l.amazonOnly}% ` +
    `over the last 12 months, with Walmart at ${l.retailers.walmart}%, Target at ` +
    `${l.retailers.target}% and Home Depot at ${l.retailers.homeDepot}%.`
  const HTML = join(ROOT, 'index.html')
  let html = await readFile(HTML, 'utf8')
  const re = /(<meta property="og:image:alt" content=")[^"]*(")/
  if (!re.test(html)) {
    console.error('\n  FAIL: og:image:alt not found in index.html.')
    process.exit(1)
  }
  html = html.replace(re, `$1${alt}$2`)

  /*
   * THE STRUCTURED DATA HAD THE WRONG WINDOW, and it is the one description on
   * the page written for machines rather than people.
   *
   * It said "by year, 2015 onward". The chart was extended to 2004 a while back
   * and this line did not move with it, so every search engine and every model
   * reading the Dataset block was told the coverage began eleven years later
   * than it does. Nobody would ever see it on screen, which is exactly why it
   * sat wrong.
   *
   * Now derived from the same series everything else uses, and the description
   * also names the origin dimension, which is real data the CSV now ships and
   * the block did not mention. temporalCoverage is added because it is the
   * schema.org field that actually answers "what years is this", rather than
   * leaving it buried in prose.
   *
   * Fatal on a miss, same as the alt text. A silent no-op here would leave the
   * old claim in place and report success.
   */
  const ldRe = /("@type":\s*"Dataset",[\s\S]*?"description":\s*")([^"]*)(")/
  if (!ldRe.test(html)) {
    console.error('\n  FAIL: JSON-LD Dataset description not found in index.html.')
    process.exit(1)
  }
  const ldDesc =
    `Share of US consumer product recalls whose CPSC retailer description names each ` +
    `major retailer, by year from ${f.year} and for the 12 months to ${l.to}, alongside the share naming Amazon ` +
    `as the sole store and the country of manufacture for each group. Includes three ` +
    `independent definitions of online sale, a description-length control, and per-field ` +
    `source coverage. Built from ${data.corpusTotal.toLocaleString()} CPSC notices going ` +
    `back to ${data.windowContext.corpusFirstYear}.`
  html = html.replace(ldRe, `$1${ldDesc}$3`)

  /* temporalCoverage, inserted once if absent and kept current thereafter. */
  const tcRe = /("temporalCoverage":\s*")[^"]*(")/
  if (tcRe.test(html)) {
    html = html.replace(tcRe, `$1${f.year}-01-01/${l.to}$2`)
  } else {
    html = html.replace(
      /("@type":\s*"Dataset",)/,
      `$1\n        "temporalCoverage": "${f.year}-01-01/${l.to}",`,
    )
  }

  /*
   * THE SIX STRINGS A READER ACTUALLY SEES FIRST, and they were the last
   * hand-typed numbers on the site.
   *
   * The page headline was derived and so was the share card. The browser tab, the
   * Google result and every shared-link preview were not: all six said "nearly
   * half" permanently, while the 2026 figure ran 50.0%, 54.5%, 52.5% and 52.3%
   * from January through April. The footer promises the numbers "cannot drift out
   * of sync". Generated here, that promise is true.
   *
   * The words come from headline.mjs through `data.headline`, the same object the
   * page and the share card read, so the three cannot disagree. "a decade ago"
   * went because it was loose: the sentence names the baseline year outright.
   */
  const ratioRow = data.series.find((s) => s.year === data.ratioFirstYear)
  const { quantity, ratio } = data.headline
  const inline = quantity.toLowerCase()
  const baseline = oneIn(ratioRow.amazonOnly)

  const META = [
    [
      /(<title>)[^<]*(<\/title>)/,
      `The Recall Record: ${inline} of US consumer product recalls now name only Amazon`,
    ],
    [
      /(<meta\s+name="description"\s+content=")[^"]*(")/,
      `${quantity} of every US consumer product recall in the last 12 months names Amazon as the only ` +
        `store, up from ${baseline} in ${ratioRow.year}. Rebuilt weekly from free government ` +
        `data, with the method and the gaps shown in full.`,
    ],
    [
      /(<meta property="og:title" content=")[^"]*(")/,
      `${quantity} of US consumer product recalls now name only Amazon`,
    ],
    [
      /(<meta\s+property="og:description"\s+content=")[^"]*(")/,
      `In ${ratioRow.year} it was ${baseline}. Now it is ${ratio}. The obvious ` +
        `objection is that everyone shops online now, and the data does not support it.`,
    ],
    [
      /(<meta name="twitter:title" content=")[^"]*(")/,
      `${quantity} of US consumer product recalls now name only Amazon`,
    ],
    [
      /(<meta\s+name="twitter:description"\s+content=")[^"]*(")/,
      `In ${ratioRow.year} it was ${baseline}. Now it is ${ratio}. Built from free ` +
        `government data.`,
    ],
  ]

  META.push([
    /(<noscript data-summary>)[\s\S]*?(<\/noscript>)/,
    `<h1>${quantity} of every consumer product recall in America is something you could only ` +
      `buy on Amazon.</h1><p>In ${f.year}, ${f.amazonOnlyCount || 'none'} of the ${f.recalls} recalls ` +
      `that year named Amazon as the only store. Over the 12 months to ${l.to} it is ` +
      `${l.amazonOnly}%, or ${l.amazonOnlyCount} of ${l.recalls}. Computed from CPSC recall ` +
      `notices. <a href="/recall-data.csv">Download the figures</a>.</p>`,
  ])

  for (const [re, value] of META) {
    if (!re.test(html)) {
      console.error(`\n  FAIL: meta pattern not found in index.html: ${re}`)
      process.exit(1)
    }
    html = html.replace(re, `$1${value}$2`)
  }

  await writeFile(HTML, html)

  /* Read every generated string back out and confirm it landed. A silent
     no-op here would leave a stale claim in the one place nobody looks. */
  const written = await readFile(HTML, 'utf8')
  for (const [re, value] of META) {
    const got = (written.match(re) ?? [])[0] ?? ''
    if (!got.includes(value)) {
      console.error(`\n  FAIL: meta did not round-trip: expected "${value.slice(0, 60)}..."`)
      process.exit(1)
    }
  }
}

const { now } = data
console.log(`\n  ${data.corpusTotal} recalls, ${data.series.length} finished years, newest ${data.newestRecallDate}`)
console.log(`  last 12 months: Amazon named in ${now.retailers.amazon}%, sole retailer in ${now.amazonOnly}% (${now.amazonOnlyCount} of ${now.recalls})`)
console.log(`  wrote ${OUT}\n`)
