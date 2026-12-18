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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RAW = join(ROOT, 'data', 'cpsc-recalls.json')
const OUT = join(ROOT, 'src', 'data', 'recalls.json')
const API = 'https://www.saferproducts.gov/RestWebServices/Recall?format=json'
const SITE = 'https://recallrecord.com'

/**
 * TWO WINDOWS, and each is set by the field it describes rather than by taste.
 *
 * CHART_FIRST_YEAR = 2004. The chart measures exactly one field, the retailer
 * sentence, and that field is populated on 99%+ of recalls in every year from
 * 2004 onward, in the same prose format it uses today. Verified year by year.
 * Before that it is mostly blank, so counting "recalls naming Amazon" there
 * would measure the field's own emptiness.
 *
 * This used to be 2015, justified in a comment as "Amazon's retail presence is
 * only meaningful from here". That is a story, not a measurement, and starting
 * a trend line at the point the trend begins is the single most damaging thing
 * a reader can catch a chart doing. Amazon is 0.0% in 2004, so the longer run
 * is also the more honest one.
 *
 * COVERAGE_FIRST_YEAR = 2015, deliberately different. The field-coverage
 * section describes what the records contain NOW, and averaging it across 2004
 * would misreport rather than inform: RemedyOptions did not exist before 2009
 * (0% for 2004-2008, 93%+ from 2011), so a blended figure would read "partly
 * filled in" when the truth is "the field was invented mid-window".
 */
const CHART_FIRST_YEAR = 2004
const COVERAGE_FIRST_YEAR = 2015

/**
 * The window used for ratio comparisons.
 *
 * "Amazon grew 4.1x while online selling grew 1.7x" needs both baselines to be
 * large enough for a ratio to mean anything. Against the 2004 baseline Amazon
 * is 0.0%, so the multiplier is undefined and every figure derived from it is
 * noise. The comparison therefore stays pinned to 2015 while the chart shows
 * the longer history, and the page says so rather than quietly mixing them.
 */
const RATIO_FIRST_YEAR = 2015

/**
 * The remedy words CPSC actually uses, as a whitelist.
 *
 * RemedyOptions is meant to be a tidy enum and mostly is, but the raw feed
 * contains at least one entry holding a full remedy paragraph and one reading
 * just "R". Matching against a known set keeps a malformed record from putting
 * a paragraph into a badge, and keeps an unrecognised value out rather than
 * guessing at it.
 */
const REMEDY_TAGS = new Set([
  'Refund',
  'Repair',
  'Replace',
  'Dispose',
  'New Instructions',
  'Inspect',
  'Label',
  'No Remedy Available',
])

/**
 * The full remedy, for the twenty records shipped as lists.
 *
 * CPSC writes this as an instruction to the reader ("Consumers should stop
 * using the charger immediately... Contact A2batt to receive a full refund"),
 * which is the single most useful sentence in a recall notice and the one thing
 * the lookup never showed. Both the prose and the one-word tag are returned:
 * the tag drives a badge, the prose is the answer.
 */
const remedyOf = (r) => ({
  remedy: ((r.Remedies ?? [])[0]?.Name ?? '').trim(),
  remedyOption:
    (r.RemedyOptions ?? [])
      .map((o) => (typeof o === 'string' ? o : o?.Option))
      .find((o) => REMEDY_TAGS.has(o)) ?? '',
})

/**
 * Other named retailers, used to test whether Amazon is the SOLE seller named.
 *
 * This list is the single most load-bearing assumption on the site, because the
 * headline figure is defined as its absence. Every name missing from it is a
 * recall that was sold at a real competing store and still counted as
 * "Amazon only".
 *
 * It began as 23 names, which was too few, and was audited against the corpus
 * rather than extended from memory: every recall classified Amazon-only was
 * re-read for any other store name, and each addition below was confirmed by
 * printing the sentence it fires on. That found REI, Nordstrom, Bass Pro,
 * Dick's, Ace Hardware, Bed Bath, Meijer, Sears, Overstock and the rest.
 *
 * Correcting it moved 2026 from 49.3% to 48.3% and 2015 from 6.9% to 5.2%, so
 * the trend it supports got STEEPER, not weaker. That direction is worth
 * stating plainly: the error had been flattering the earlier years, which is
 * the opposite of the direction a motivated author drifts.
 *
 * Names are stems, matched with word boundaries by `namesRetailer` below, so
 * "lowe" catches Lowe's and Lowes without catching "lower".
 */
const OTHER_RETAILERS = [
  // mass merchants, clubs, discounters
  'walmart', 'target', 'costco', "sam's club", "bj's", 'meijer', 'big lots',
  'dollar', 'five below', 'tj maxx', 'marshalls', 'ross stores', 'burlington',
  // home improvement and hardware
  'home depot', 'lowe', 'menards', 'ace hardware', 'tractor supply',
  'harbor freight',
  // marketplaces and online-native sellers
  'ebay', 'etsy', 'temu', 'shein', 'aliexpress', 'alibaba', 'wayfair',
  'overstock', 'zappos', 'chewy', 'newegg', 'wish.com',
  // electronics
  'best buy', 'gamestop',
  // department stores
  'macy', 'kohl', 'nordstrom', 'bloomingdale', 'dillard', 'saks',
  'neiman marcus', 'jcpenney', 'j.c. penney', 'sears', 'kmart', 'belk',
  // grocery and drug
  'kroger', 'publix', 'safeway', 'albertsons', 'aldi', 'lidl', 'whole foods',
  'trader joe', 'sprouts', 'wegmans', 'giant eagle', 'hy-vee', 'shoprite',
  'cvs', 'walgreen', 'rite aid',
  // specialty
  'rei', 'bass pro', 'cabela', "dick's sporting", 'academy sports', 'petco',
  'petsmart', 'michaels', 'joann', 'hobby lobby', 'ulta', 'sephora',
  'bed bath', 'crate and barrel', 'pottery barn', 'west elm', 'ikea',
  'williams-sonoma', 'staples', 'office depot', 'officemax', 'autozone',
  'advance auto', "o'reilly auto", 'pep boys', 'gnc', 'vitamin shoppe',
  'foot locker', 'dsw', 'qvc',
  /*
   * The squashed storefront spellings, listed separately because a word
   * boundary cannot find them. "bedbathandbeyond.com" contains "bed bath" only
   * as "bedbath", and the character after it is "a", so \bbed\s*bath\b has no
   * boundary to close on and the recall counted as Amazon-only. Dropping the
   * trailing boundary would fix these and break far more, so the compound forms
   * are named outright. Found by audit, five recalls corpus-wide, none in 2025
   * or 2026, so no headline figure moves.
   */
  'bedbathandbeyond', 'dickssportinggoods', 'nordstromrack', 'williamssonoma',
  'homedepot', 'bestbuy', 'samsclub', 'traderjoes', 'wholefoods', 'acehardware',
]

/**
 * Match a retailer stem inside the CPSC retailer sentence.
 *
 * Plain substring matching was wrong in both directions, and both were found by
 * checking rather than by reasoning about it:
 *
 *   Too strict. CPSC writes storefront names, so a sentence reads "Online at
 *   Amazon.com, BestBuy.com and Wybotpool.com". The stem "best buy" has a space
 *   that "bestbuy.com" does not, so that recall counted as Amazon-only while
 *   naming Best Buy in plain sight. Hence \s* between words.
 *
 *   Too loose. Squashing spaces out of BOTH sides, which was the first fix,
 *   made "belk" match belkin.com, "gap" match "Marietta, GA" and "sam's" match
 *   DirecTV. Hence the word boundaries.
 *
 * The trailing (?:'?s)? keeps the stems working: "lowe" has to catch Lowe's and
 * Lowes, "cabela" has to catch Cabela's, without "belk" reaching Belkin.
 *
 * Every stem in OTHER_RETAILERS was verified by printing the text it matched
 * and the sentence around it. None of them fire on a false positive.
 *
 * Hyphens are stripped from the haystack first, because CPSC wrote "Wal-Mart"
 * with a hyphen on 159 older notices and the stem "walmart" has none, so the
 * word boundary fell between "wal" and "mart" and the match failed. Removing
 * hyphens makes "wal-mart" read as "walmart" without touching anything the
 * length control measures, since that reads the untouched blob.
 */
const HYPHENS = /[-\u2010-\u2015]/g
/*
 * The stem is split on hyphens as well as spaces, and that is a fix rather than
 * a tidy-up. The haystack has its hyphens stripped, so "williams-sonoma.com"
 * becomes "williamssonoma.com", while the stem kept its hyphen and compiled to
 * \bwilliams-sonoma\b, which can never match a string with no hyphen in it.
 * Verified before changing: the stems "williams-sonoma" and "hy-vee" could not
 * fire on any record in the corpus. Splitting on both makes the two sides agree.
 */
const namesRetailer = (blob, stem) =>
  new RegExp(
    '\\b' +
      stem
        .split(/[\s-]+/)
        .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "'?"))
        .join('\\s*') +
      "(?:'?s)?\\b",
    'i',
  ).test(blob.replace(HYPHENS, ''))

/** The five series on the main chart. */
/**
 * The five lines on the chart, and how each one is matched.
 *
 * These used to be matched with plain `includes`, which was a real error and it
 * ran one way: it understated the comparators and so flattered the finding. The
 * counts below are from the 9,969-record cached feed, 2004 on.
 *
 *   home depot   substring 283, word boundary 335.
 *                CPSC writes the storefront as "homedepot.com" with no space,
 *                which "home depot" cannot see. All 52 extra rows were read;
 *                every one is a genuine homedepot.com mention. 2021 was
 *                published as 5.5% against a true 9.6%.
 *   target       substring caught "targeted national advertisements" (2009).
 *   ebay         substring caught "bunniesbythebay.com" (2015).
 *   walmart      identical either way, once hyphens are stripped.
 *
 * So four of the five want `namesRetailer`, the word-boundary matcher the rest
 * of this file already uses. Amazon is the exception and stays on `includes`,
 * for two reasons that both point the same way. It has zero false positives in
 * the corpus, nothing else contains the letters "amazon". And it has exactly
 * one true positive that word boundaries would throw away: a 2025 notice reads
 * "online atamazon.com", CPSC's own typo for "at amazon.com", which `\b` cannot
 * see past. Dropping it would also split Amazon from `amazonOnly` below, which
 * matches on `includes('amazon')`, and assertSane requires amazonOnly never to
 * exceed the Amazon line.
 */
const TRACKED = [
  { key: 'amazon', label: 'Amazon', match: 'amazon', loose: true },
  { key: 'walmart', label: 'Walmart', match: 'walmart' },
  { key: 'target', label: 'Target', match: 'target' },
  { key: 'homeDepot', label: 'Home Depot', match: 'home depot' },
  { key: 'ebay', label: 'eBay', match: 'ebay' },
]

/**
 * Three independent definitions of "sold online".
 * Shipping all three is deliberate: the confounder argument has to hold under
 * every reasonable definition, or it is not an argument.
 */
const ONLINE_DEFS = {
  strict: (b) => b.includes('online at') || b.includes('sold online'),
  mid: (b) => b.includes('online') || b.includes('.com') || b.includes('website'),
  loose: (b) =>
    b.includes('online') || b.includes('.com') || b.includes('website') ||
    ['amazon', 'ebay', 'temu', 'shein', 'wayfair', 'etsy', 'aliexpress'].some((k) => b.includes(k)),
}

const retailerText = (r) =>
  (r.Retailers ?? []).map((x) => x?.Name ?? '').join(' ').toLowerCase()


const pct = (n, d) => (d === 0 ? null : Math.round((n / d) * 1000) / 10)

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

function build(all) {
  const byYear = new Map()
  for (const r of all) {
    const y = (r.RecallDate ?? '').slice(0, 4)
    if (!/^\d{4}$/.test(y) || Number(y) < CHART_FIRST_YEAR) continue
    if (!byYear.has(y)) byYear.set(y, [])
    byYear.get(y).push(r)
  }

  const years = [...byYear.keys()].sort()
  const series = years.map((year) => {
    const recalls = byYear.get(year)
    const blobs = recalls.map(retailerText)
    const n = blobs.length

    const retailers = Object.fromEntries(
      // Both paths strip hyphens first, so the Walmart line catches the older
      // "Wal-Mart" spelling. See TRACKED for why Amazon alone stays loose.
      TRACKED.map((t) => [
        t.key,
        pct(
          blobs.filter((b) => (t.loose ? b.replace(HYPHENS, '').includes(t.match) : namesRetailer(b, t.match))).length,
          n,
        ),
      ]),
    )

    // Amazon named, and no other major retailer named alongside it.
    const amazonOnly = blobs.filter(
      (b) => b.includes('amazon') && !OTHER_RETAILERS.some((o) => namesRetailer(b, o)),
    ).length

    const online = Object.fromEntries(
      Object.entries(ONLINE_DEFS).map(([k, f]) => [k, pct(blobs.filter(f).length, n)]),
    )

    /**
     * Robustness check, computed rather than asserted.
     *
     * The obvious way this finding could be fake: if CPSC started writing
     * LONGER retailer descriptions, more names would match by accident and
     * every retailer's share would drift up together.
     *
     * So we also measure Amazon's share among only the SHORT descriptions,
     * holding length roughly constant. If the trend survives that, it is not a
     * verbosity artifact. (It does, and it gets steeper, because more recalls
     * now have exactly one retailer to name.)
     */
    const lens = blobs.map((b) => b.length).sort((a, b) => a - b)
    const short = blobs.filter((b) => b.length <= 150)

    /**
     * THE SHARPEST FORM OF THE COUNTERARGUMENT, and the reason the longer
     * window is worth having.
     *
     * "Everyone shops online now" was previously answered with a pair of
     * multipliers: Amazon grew 4.1x, online selling overall grew 1.7x. That
     * works, but it asks the reader to hold two ratios in their head, and it
     * collapses entirely against the 2004 baseline where Amazon is 0.0% and
     * the multiplier is undefined.
     *
     * This asks the question directly instead. Among recalls that WERE sold
     * online, what share name Amazon? If the answer rises, Amazon is taking
     * share inside e-commerce rather than riding it, and the growth of online
     * shopping cannot be the explanation. No ratio, no baseline problem.
     *
     * It runs 0.0% in 2004 to 70.1% in 2026.
     */
    const onlineBlobs = blobs.filter(ONLINE_DEFS.mid)

    /**
     * COUNTRY OF ORIGIN, CROSS-TABBED AGAINST THE AMAZON MEASURE.
     *
     * ManufacturerCountries is populated on 98.6% to 100% of recalls in every
     * year since 2015 and was previously read only to draw a coverage ring.
     * Split the same way the chart splits, it carries a second finding: in 2026
     * 95.2% of the recalls naming Amazon alone are Chinese-made, against 66.8%
     * of everything else. The gap is positive in all twelve years measured.
     *
     * WHAT THIS IS NOT. It is a correlation, and the page has to say so as
     * loudly as it says the number. The likely mechanism is that a marketplace
     * of third-party sellers carries more direct-from-manufacturer importers
     * than a shelf at Target does, which is a fact about how the two channels
     * are structured, not evidence that one causes unsafe manufacturing.
     *
     * Coverage is emitted alongside so the page can never quote a share without
     * being able to say what it is a share OF.
     */
    const soleOf = (b) =>
      b.includes('amazon') && !OTHER_RETAILERS.some((o) => namesRetailer(b, o))
    const known = recalls
      .map((r, i) => ({ r, sole: soleOf(blobs[i]) }))
      .filter(({ r }) => (r.ManufacturerCountries ?? []).some((c) => c?.Country))
    const isChina = ({ r }) =>
      (r.ManufacturerCountries ?? []).some((c) => (c?.Country ?? '') === 'China')
    const soleKnown = known.filter((x) => x.sole)
    const restKnown = known.filter((x) => !x.sole)

    /**
     * How leaky is "only Amazon", counted two ways.
     *
     * The headline says "something you could only buy on Amazon". The measure
     * underneath it is narrower than that sentence: it says no other MAJOR
     * retailer is named. Two kinds of thing slip through that gap, and rather
     * than argue either one away, both are counted so /method can show them and
     * the counts refresh themselves every week.
     *
     *   soleAlsoDirect: names another website too. Reading the sentences, these
     *   are overwhelmingly the brand's own shopfront (giantex.com, nimood.com,
     *   vivehealth.com), which is a maker selling direct, not a rival store.
     *
     *   soleAlsoStore: the sentence still uses the words store, shop or retailer
     *   for somewhere that is not Amazon. These are small, regional or niche
     *   sellers (a New York discount store, independent hobby shops, one Florida
     *   electronics chain), not national chains. They are deliberately NOT added
     *   to OTHER_RETAILERS: that list is national chains, and chasing an
     *   unbounded tail of one-off shop names to nudge the figure is exactly the
     *   thumb-on-the-scale this project refuses. The honest move is to disclose
     *   the count, not to tune it away.
     */
    const soleBlobs = blobs.filter(soleOf)
    const soleAlsoDirect = soleBlobs.filter((b) =>
      [...b.matchAll(/\b([a-z0-9-]+)\.(?:com|net|org|shop|co)\b/g)].some(
        (m) => !m[1].includes('amazon'),
      ),
    ).length
    const soleAlsoStore = soleBlobs.filter((b) =>
      /\bstores?\b|\bshops?\b|\bretailers?\b|\bboutique/.test(b),
    ).length
    // Names Amazon and nothing else identifiable: no other website, no other
    // store word at all. This is the strict floor the copy can stand on without
    // an asterisk, and it subtracts BOTH leaks rather than only the websites.
    const soleClean = soleBlobs.filter(
      (b) =>
        ![...b.matchAll(/\b([a-z0-9-]+)\.(?:com|net|org|shop|co)\b/g)].some(
          (m) => !m[1].includes('amazon'),
        ) && !/\bstores?\b|\bshops?\b|\bretailers?\b|\bboutique/.test(b),
    ).length

    const origin = {
      coverage: pct(known.length, n),
      soleN: soleKnown.length,
      restN: restKnown.length,
      soleChina: soleKnown.length ? pct(soleKnown.filter(isChina).length, soleKnown.length) : null,
      restChina: restKnown.length ? pct(restKnown.filter(isChina).length, restKnown.length) : null,
    }

    return {
      year: Number(year),
      origin,
      recalls: n,
      retailerFieldPopulated: pct(blobs.filter((b) => b.length > 0).length, n),
      retailers,
      amazonOnly: pct(amazonOnly, n),
      amazonOnlyCount: amazonOnly,
      soleAlsoDirect,
      soleAlsoStore,
      soleClean,
      soleCleanPct: pct(soleClean, amazonOnly),
      soleCleanShare: pct(soleClean, n),
      online,
      medianDescriptionChars: lens[Math.floor(lens.length / 2)] ?? null,
      amazonAmongShort: pct(short.filter((b) => b.includes('amazon')).length, short.length),
      amazonOfOnline: pct(onlineBlobs.filter((b) => b.includes('amazon')).length, onlineBlobs.length),
      onlineCount: onlineBlobs.length,
      shortCount: short.length,
    }
  })

  /**
   * WHY THE WINDOW STARTS WHERE IT DOES, computed rather than asserted.
   *
   * The corpus reaches back to 1973, which invites the fair question of why a
   * page about it only looks at part. The answer has two halves and only one of
   * them is a constraint:
   *
   *   1. A constraint. The Retailers field, the single field this entire piece
   *      rests on, is essentially absent before 2001. Measuring "share of
   *      recalls naming Amazon" against a decade where almost no recall names
   *      any retailer would be measuring the field's own emptiness.
   *
   *   2. A choice. From 2001 the field is populated on 99%+ of records and the
   *      prose format is the same one it uses today, so the data would support
   *      starting earlier.
   *
   * Publishing both halves is the point. A cutoff presented as forced, when it
   * was chosen, is exactly the kind of quiet thumb on the scale this page is
   * about. Every figure here is measured so the claim cannot drift.
   */
  const perYear = new Map()
  for (const r of all) {
    const y = Number((r.RecallDate ?? '').slice(0, 4))
    if (!Number.isInteger(y)) continue
    if (!perYear.has(y)) perYear.set(y, [])
    perYear.get(y).push(r)
  }
  const allYears = [...perYear.keys()].sort((a, b) => a - b)
  const populated = (rs) => pct(rs.filter((r) => retailerText(r).length > 0).length, rs.length)

  /*
   * First year the field is reliable, and reliable in every year after it, so a
   * single good year early on cannot be mistaken for the start of the record.
   *
   * THE IN-PROGRESS YEAR DOES NOT GET A VOTE, and giving it one took the build
   * down on 2026-09-03.
   *
   * CPSC fills the retailer field in after publication, so the newest year runs
   * soft until it settles. That morning the corpus went from 9,970 records to
   * 9,975 inside an hour and 2026 fell from exactly 99.0% to 97.8%. Because the
   * test reads "this year AND every year after it", one soft year at the END
   * disqualified every candidate before it, `find` returned undefined, and the
   * next line crashed on `perYear.get(undefined)` with "Cannot read properties
   * of undefined (reading 'filter')" before assertSane ever ran. Fail-closed,
   * but the report named nothing and pointed at the wrong line.
   *
   * Completed years decide where the reliable era starts, which is the only
   * thing this figure is used to say. Dropping the last year from the test can
   * only ever move the answer earlier, never later, so it cannot manufacture a
   * reliable start that is not there. A real collapse in the current year is
   * still caught downstream: assertSane fails any year under 95%.
   */
  const settledYears = allYears.slice(0, -1)
  const firstReliableYear = settledYears.find(
    (y, i) => settledYears.slice(i).every((z) => (populated(perYear.get(z)) ?? 0) >= 99),
  )
  if (firstReliableYear === undefined) {
    throw new Error(
      'No year has a 99% populated retailer field that holds for every later year, so the ' +
        'chart has no honest starting point. Retailer field by completed year: ' +
        settledYears.map((y) => `${y}=${populated(perYear.get(y))}%`).join(' '),
    )
  }
  const preReliable = all.filter(
    (r) => Number((r.RecallDate ?? '').slice(0, 4)) < firstReliableYear,
  )
  const reliableStartRows = perYear.get(firstReliableYear)

  const windowContext = {
    corpusFirstYear: allYears[0],
    firstReliableYear,
    preReliableRecalls: preReliable.length,
    preReliableRetailerPct: populated(preReliable),
    amazonAtReliableStart: pct(
      reliableStartRows.filter((r) => retailerText(r).includes('amazon')).length,
      reliableStartRows.length,
    ),
    analyzedFrom: CHART_FIRST_YEAR,
  }

  // Field coverage, published on the methodology page including the failures.
  const scope = all.filter((r) => Number((r.RecallDate ?? '').slice(0, 4)) >= COVERAGE_FIRST_YEAR)
  const cov = (fn) => pct(scope.filter(fn).length, scope.length)
  const coverage = {
    total: scope.length,
    retailers: cov((r) => (r.Retailers ?? []).length > 0),
    injuries: cov((r) => (r.Injuries ?? []).length > 0),
    remedyOptions: cov((r) => (r.RemedyOptions ?? []).length > 0),
    images: cov((r) => (r.Images ?? []).length > 0),
    manufacturers: cov((r) => (r.Manufacturers ?? []).length > 0),
    manufacturerCountries: cov((r) => (r.ManufacturerCountries ?? []).length > 0),
    hazards: cov((r) => (r.Hazards ?? []).length > 0),
    importers: cov((r) => (r.Importers ?? []).length > 0),
  }

  /**
   * Per-year coverage, but only for the fields that actually move.
   *
   * Six of the ten fields checked sit between 99.4% and 100% in every single
   * year (Images is 100.0 twelve years running), so charting them over time
   * would be twelve identical flat lines. Only Manufacturer and Importer have a
   * trend, so only those two get one.
   */
  const trend = Object.fromEntries(
    ['Manufacturers', 'Importers'].map((field) => [
      field === 'Manufacturers' ? 'manufacturer' : 'importer',
      years.map((year) => {
        const v = byYear.get(year)
        return { year: Number(year), pct: pct(v.filter((r) => (r[field] ?? []).length > 0).length, v.length) }
      }),
    ]),
  )

  /**
   * A claim we do NOT make, computed so the page can say why.
   *
   * The obvious follow-on from "manufacturer identification is collapsing" is
   * "because these are anonymous marketplace sellers". Tested, and it fails.
   * Aggregated it looks convincing, but the gap is a time artifact: Amazon-only
   * recalls cluster in the recent years where manufacturer coverage is low for
   * everyone. Year by year the gap flips sign, and in the two most recent years
   * with the largest samples it is roughly zero.
   */
  const known = (rs) => pct(rs.filter((r) => (r.Manufacturers ?? []).length > 0).length, rs.length)
  const manufacturerTest = years.map((year) => {
    const v = byYear.get(year)
    const amz = v.filter((r) => {
      const b = retailerText(r)
      // namesRetailer, not b.includes, so this "Amazon-only" matches the one the
      // headline and the origin split use. A public repo that says "go check it
      // yourself" cannot define its central term three different ways.
      return b.includes('amazon') && !OTHER_RETAILERS.some((o) => namesRetailer(b, o))
    })
    const rest = v.filter((r) => !amz.includes(r))
    return {
      year: Number(year),
      amazonOnly: { n: amz.length, manufacturerKnown: known(amz) },
      everythingElse: { n: rest.length, manufacturerKnown: known(rest) },
    }
  })

  /**
   * The biggest recalls of the latest year, by units, with their photography.
   *
   * NumberOfUnits is prose, not a number: "About 1,719,995" or
   * "About 1,500,000 (In addition, about 43,700 were sold in Canada)". We take
   * the FIRST figure only, which is the US count, and keep the original string
   * so the page can show what it parsed from. Anything unparseable is dropped
   * rather than guessed at.
   */
  const parseUnits = (s) => {
    const m = String(s ?? '').match(/([\d,]{2,})/)
    return m ? Number(m[1].replace(/,/g, '')) : null
  }

  const latest = years.at(-1)
  const biggest = byYear
    .get(latest)
    .map((r) => {
      const products = r.Products ?? []
      const units = products.map((p) => parseUnits(p.NumberOfUnits)).filter((n) => n != null)
      const image = (r.Images ?? [])[0]
      if (!units.length || !image?.URL) return null
      // At least one CPSC image URL ships with a literal space in the filename.
      // Browsers cope, most other clients do not, so encode it here.
      const imageUrl = image.URL.replace(/ /g, '%20')
      return {
        title: r.Title ?? '',
        product: products[0]?.Name ?? '',
        units: Math.max(...units),
        unitsRaw: products.find((p) => parseUnits(p.NumberOfUnits) === Math.max(...units))
          ?.NumberOfUnits ?? '',
        date: (r.RecallDate ?? '').slice(0, 10),
        image: imageUrl,
        imageCaption: image.Caption ?? '',
        url: r.URL ?? '',
        retailerText: (r.Retailers ?? [])[0]?.Name ?? '',
        hazard: (r.Hazards ?? [])[0]?.Name ?? '',
        ...remedyOf(r),
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.units - a.units)
    .slice(0, 10)

  /**
   * The ten most recent recalls, full stop.
   *
   * /check used to build this list by taking `biggest` and re-sorting it by
   * date, which is not the same thing and was quietly wrong. `biggest` is the
   * ten LARGEST recalls of the year by units; sorting those by date gives the
   * most recent members of a set chosen for size. On the data at time of
   * writing that produced Aug 6, Jul 30, Jul 9, Jul 2 and Apr 30 under a
   * heading that said "Most recent recalls", with hundreds of genuinely more
   * recent recalls missing because they were not big enough to make a list the
   * reader was never shown.
   *
   * This one is sorted by date across the whole working set and nothing else.
   *
   * Units are optional here, unlike in `biggest`. NumberOfUnits is prose and
   * does not always parse, and dropping a recall from a recency list because
   * its unit count is unreadable would reintroduce exactly the kind of silent
   * selection this is fixing. RecallRow already guards on `units != null`.
   * Images are required, which costs nothing: coverage.images is 100%.
   */
  const recent = scope
    .map((r) => {
      const products = r.Products ?? []
      const image = (r.Images ?? [])[0]
      if (!image?.URL) return null
      /* A STUB IS NOT A RECALL YET.
         CPSC sometimes posts the shell of a notice before the text is written.
         On 2026-09-03 one arrived with a photograph, an empty Products array
         and an empty Remedies array, so /check rendered a nameless row under
         "Most recent recalls" and the suite failed on a listed recall that
         does not say what to do about it. Exactly one record in 8,287 is
         nameless and it is that one, so this excludes stubs and nothing else:
         Remedies is otherwise 100% populated in every year since 2020. */
      if (!products[0]?.Name) return null
      const units = products.map((p) => parseUnits(p.NumberOfUnits)).filter((n) => n != null)
      const max = units.length ? Math.max(...units) : null
      return {
        title: r.Title ?? '',
        product: products[0]?.Name ?? '',
        units: max,
        unitsRaw:
          max == null
            ? ''
            : products.find((p) => parseUnits(p.NumberOfUnits) === max)?.NumberOfUnits ?? '',
        date: (r.RecallDate ?? '').slice(0, 10),
        image: image.URL.replace(/ /g, '%20'),
        imageCaption: image.Caption ?? '',
        url: r.URL ?? '',
        retailerText: (r.Retailers ?? [])[0]?.Name ?? '',
        hazard: (r.Hazards ?? [])[0]?.Name ?? '',
        ...remedyOf(r),
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 10)

  const dates = scope.map((r) => r.RecallDate).filter(Boolean).sort()

  /* How much of the latest year is actually in hand, so the page can state the
     partial-year caveat precisely instead of just waving at it. */
  const newest = dates.at(-1) ?? null
  const latestYear = series.at(-1)
  const monthsElapsed = newest ? Number(newest.slice(5, 7)) : null

  /* No build timestamp in the payload, deliberately. It made every run differ
     from the last, so the weekly job committed every week whether or not a
     single figure had moved. The data vintage is newestRecallDate and the run
     time is the commit date; a field that only records "I ran" is noise that
     defeats change detection. */
  return {
    partialYear: latestYear
      ? { year: latestYear.year, throughDate: newest?.slice(0, 10) ?? null, monthsElapsed }
      : null,
    source: API,
    license: 'US Government public domain',
    corpusTotal: all.length,
    windowContext,
    /* Quoted on /check as the reason it cannot confirm the exact item someone
       is holding. Computed, because a hand-typed "about 4%" is precisely the
       kind of figure that goes quietly wrong. */
    upcCoverage: pct(all.filter((r) => (r.ProductUPCs ?? []).length > 0).length, all.length),
    firstYear: CHART_FIRST_YEAR,
    coverageFirstYear: COVERAGE_FIRST_YEAR,
    ratioFirstYear: RATIO_FIRST_YEAR,
    newestRecallDate: dates.at(-1)?.slice(0, 10) ?? null,
    series,
    coverage,
    trend,
    manufacturerTest,
    biggest,
    recent,
    trackedRetailers: TRACKED.map(({ key, label }) => ({ key, label })),
  }
}

/**
 * Fail loudly rather than silently shipping a stale or broken build.
 * A self-updating page that quietly rots into wrong numbers is worse than no page.
 */
/**
 * How much of the corpus is allowed to disappear between two builds.
 *
 * Not zero. CPSC really does withdraw and merge notices after publication, and
 * that is ordinary housekeeping rather than a fault: the corpus went 9,969 to
 * 9,966 over eight days in August 2026, three records, all legitimate. A guard
 * that fired on that would be turned off within a month, which is worse than
 * no guard.
 *
 * 0.5% of the current corpus is about fifty records. Fifty notices vanishing in
 * a week is not housekeeping, it is a truncated response or a changed endpoint,
 * which is the case worth failing the build over.
 */
const MAX_SHRINK = 0.005

function assertSane(d, previous) {
  const problems = []
  if (d.corpusTotal < 9000) problems.push(`corpus is ${d.corpusTotal}, expected 9000+`)

  /* THE FLOOR ABOVE CANNOT SEE A SHRINK, only a collapse.
     README claimed this script "asserts the corpus has not shrunk" while the
     only check was that hardcoded 9,000. The corpus had already shrunk by three
     records with nothing to notice, and a CPSC response truncated to, say,
     9,100 records would have sailed through and quietly restated every figure
     on the site. Comparing against the last PUBLISHED total is what makes the
     claim true, and it is available for free: this runs before the new
     recalls.json is written, so the file on disk is still the old one. */
  if (previous && d.corpusTotal < previous * (1 - MAX_SHRINK)) {
    const lost = previous - d.corpusTotal
    problems.push(
      `corpus shrank from ${previous} to ${d.corpusTotal}, losing ${lost} records ` +
        `(${((lost / previous) * 100).toFixed(2)}%, over the ${(MAX_SHRINK * 100).toFixed(1)}% allowed)`,
    )
  }

  if (d.series.length < 10) problems.push(`only ${d.series.length} years of series`)

  const ageDays = (Date.now() - new Date(d.newestRecallDate).getTime()) / 864e5
  if (!(ageDays < 28)) problems.push(`newest recall is ${Math.round(ageDays)} days old, expected under 28`)

  for (const y of d.series) {
    if (y.retailerFieldPopulated < 95) {
      problems.push(`${y.year}: retailer field only ${y.retailerFieldPopulated}% populated`)
    }
    if (y.amazonOnly > y.retailers.amazon) {
      problems.push(`${y.year}: amazonOnly (${y.amazonOnly}) exceeds amazon (${y.retailers.amazon})`)
    }
  }

  if (problems.length) {
    console.error('\nDATA ASSERTIONS FAILED:')
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
}

/* Read before write, so `previous` is the total the site is currently serving.
   Absent on a first build or a clean checkout, and the guard skips rather than
   inventing a baseline. */
const previousTotal = await readFile(OUT, 'utf8').then(
  (t) => JSON.parse(t).corpusTotal,
  () => null,
)

const raw = await loadRaw()
const data = build(raw)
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
const csv = [
  cols.join(','),
  ...data.series.map((d) => [
    d.year, d.recalls, d.retailers.amazon, d.amazonOnly, d.amazonOnlyCount,
    d.retailers.walmart, d.retailers.target, d.retailers.homeDepot,
    d.retailers.ebay, d.online.mid,
    d.origin?.soleChina ?? '', d.origin?.restChina ?? '', d.origin?.coverage ?? '',
  ].join(',')),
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
    const url = r.URL ?? ''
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
  const l = data.series.at(-1)
  const alt =
    `A line chart showing the share of US consumer product recalls that name Amazon as ` +
    `the only store, rising from ${f.amazonOnly}% in ${f.year} to ${l.amazonOnly}% ` +
    `in ${l.year} while Walmart, Target and Home Depot stay far lower.`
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
    `major retailer, by year, ${f.year} to ${l.year}, alongside the share naming Amazon ` +
    `as the sole store and the country of manufacture for each group. Includes three ` +
    `independent definitions of online sale, a description-length control, and per-field ` +
    `source coverage. Built from ${data.corpusTotal.toLocaleString()} CPSC notices going ` +
    `back to ${data.windowContext.corpusFirstYear}.`
  html = html.replace(ldRe, `$1${ldDesc}$3`)

  /* temporalCoverage, inserted once if absent and kept current thereafter. */
  const tcRe = /("temporalCoverage":\s*")[^"]*(")/
  if (tcRe.test(html)) {
    html = html.replace(tcRe, `$1${f.year}/${l.year}$2`)
  } else {
    html = html.replace(
      /("@type":\s*"Dataset",)/,
      `$1\n        "temporalCoverage": "${f.year}/${l.year}",`,
    )
  }

  /*
   * THE SIX STRINGS A READER ACTUALLY SEES FIRST, and they were the last
   * hand-typed numbers on the site.
   *
   * The page headline is derived (`amazonOnly >= 50 ? 'Half' : 'Nearly half'`)
   * and so is the share card. The browser tab, the Google result and every
   * shared-link preview were not: all six said "nearly half" permanently.
   *
   * That is not hypothetical drift. Measured on this very feed, the 2026
   * cumulative share ran 50.0%, 54.5%, 52.5% and 52.3% from January through
   * April before settling to 48.3%. Any week it sits above fifty, the page and
   * the social image read "Half" while the tab and every link preview still
   * read "Nearly half", and the footer promises the numbers "cannot drift out
   * of sync". Generated here, that promise is true.
   *
   * "a decade ago" also went, because it was loose: a decade before 2026 is
   * 2016, when the figure was one in ten. The number quoted is the ratio-year
   * baseline, so the sentence now names that year outright.
   */
  const word = (n) =>
    [
      'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
      'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
      'nineteen', 'twenty', 'twenty-one', 'twenty-two', 'twenty-three', 'twenty-four',
      'twenty-five',
    ][n] ?? String(n)

  const ratioRow = data.series.find((s) => s.year === data.ratioFirstYear)
  const Half = l.amazonOnly >= 50 ? 'Half' : 'Nearly half'
  const half = Half.toLowerCase()
  const oneInTwo = l.amazonOnly >= 50 ? 'one in two' : 'nearly one in two'
  const baseline = `one in ${word(Math.round(100 / ratioRow.amazonOnly))}`

  const META = [
    [
      /(<title>)[^<]*(<\/title>)/,
      `The Recall Record: ${half} of US consumer product recalls now name only Amazon`,
    ],
    [
      /(<meta\s+name="description"\s+content=")[^"]*(")/,
      `${Half} of every US consumer product recall in ${l.year} names Amazon as the only ` +
        `store, up from ${baseline} in ${ratioRow.year}. Rebuilt weekly from free government ` +
        `data, with the method and the gaps shown in full.`,
    ],
    [
      /(<meta property="og:title" content=")[^"]*(")/,
      `${Half} of US consumer product recalls now name only Amazon`,
    ],
    [
      /(<meta\s+property="og:description"\s+content=")[^"]*(")/,
      `In ${ratioRow.year} it was ${baseline}. This year it is ${oneInTwo}. The obvious ` +
        `objection is that everyone shops online now, and the data does not support it.`,
    ],
    [
      /(<meta name="twitter:title" content=")[^"]*(")/,
      `${Half} of US consumer product recalls now name only Amazon`,
    ],
    [
      /(<meta\s+name="twitter:description"\s+content=")[^"]*(")/,
      `In ${ratioRow.year} it was ${baseline}. This year it is ${oneInTwo}. Built from free ` +
        `government data.`,
    ],
  ]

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

const latest = data.series.at(-1)
console.log(`\n  ${data.corpusTotal} recalls, ${data.series.length} years, newest ${data.newestRecallDate}`)
console.log(`  ${latest.year}: Amazon named in ${latest.retailers.amazon}%, sole retailer in ${latest.amazonOnly}%`)
console.log(`  wrote ${OUT}\n`)
