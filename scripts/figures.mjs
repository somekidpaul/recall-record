/**
 * Every figure on the site, computed from the raw feed and nothing else.
 *
 * Split out of build-data.mjs so it can be imported without fetching, writing
 * or exiting. That is what lets january.test.ts hand it a feed from a date that
 * has not happened yet and check the page still makes sense. The fetch, the
 * files and the meta tags stay in build-data.mjs.
 */
import { describeShare } from './headline.mjs'

export const API = 'https://www.saferproducts.gov/RestWebServices/Recall?format=json'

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
export const REMEDY_TAGS = new Set([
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
/**
 * A notice's address, whatever state CPSC sent it in, or '' when there is none.
 *
 * Most are https://www.cpsc.gov/. 129 dated 2026 have no www, two have a typo in
 * the scheme, and one is the same address pasted twice in a row. The search index
 * shortens these by their common start, so an odd one was stored whole, had the
 * start added again, and "Read the notice" went to a 404.
 *
 * Typos in an address are typed at the front, so this keeps what follows the last
 * place a cpsc.gov host starts, before any ? or #, and puts a good front on it.
 * Anything else has to be a real address on a site CPSC runs. What is left gets
 * no link at all: a dead link, or one labelled "Read the notice" that opens
 * something else, is worse than none. Nothing here can stop the weekly update.
 */
const NOTICE_HOSTS = new Set(['www.cpsc.gov', 'onsafety.cpsc.gov', 'www.saferproducts.gov', 'saferproducts.gov'])
/* Where a host can start: the front, after the scheme's colon, or after //. Not
   after a single / in the middle of a path. */
const CPSC_HOST = /(?:^|:\/{0,2}|\/\/)(?:w+\.)?cpsc\.gov\.?(?::\d+)?\//gi
export const cleanUrl = (raw) => {
  /* Seven real notices have spaces in the address and open fine, so spaces stay.
     A second address after a space is cut off. */
  const text = (raw ?? '').trim().replace(/\s+https?:.*$/i, '')
  if (!text) return ''
  const head = text.split(/[?#]/)[0]
  const site = [...head.matchAll(CPSC_HOST)].at(-1)
  const url = site ? `https://www.cpsc.gov/${text.slice(site.index + site[0].length)}` : text
  try {
    const u = new URL(url)
    const fine = /^https?:$/.test(u.protocol) && !u.username && !u.password && NOTICE_HOSTS.has(u.hostname)
    return fine ? url : ''
  } catch {
    return ''
  }
}

/**
 * The day a recall was announced, or null when it does not have one yet.
 *
 * The one place a recall's date is read. A date has to be a real day, written
 * YYYY-MM-DD, and not after `asOf`, the day the feed was fetched. A missing
 * date used to count as the year 0, so as before 2004, and a typo like 2062
 * moved the whole 12-month window to 2062 and stopped the build. Tests read
 * dates through here too, so the two cannot disagree about which recalls count.
 */
export const recallDay = (r, asOf) => {
  const d = (r?.RecallDate ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null
  const t = Date.parse(`${d}T00:00:00Z`)
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== d) return null
  return d <= asOf ? d : null
}

/**
 * How many units were recalled in the US, from CPSC's prose, or null.
 *
 * The one place a unit count is read. It used to take the first run of two or
 * more digits, so "About 31.5 million" read as 31, "About 6.3 million" as
 * nothing, and "1.7 million (In addition, about 96,000 were sold in Canada)" as
 * 96,000. The biggest recall of the last 12 months was missing from that list.
 * Now: the first number before any bracket, with "million" or "billion" applied.
 * That is the US figure in every shape the feed uses.
 */
export const parseUnits = (s) => {
  const us = String(s ?? '').split('(')[0]
  const m = us.match(/(\d[\d,]*(?:\.\d+)?)\s*(million|billion)?/i)
  if (!m) return null
  const n = Number(m[1].replace(/,/g, '')) * ({ million: 1e6, billion: 1e9 }[m[2]?.toLowerCase()] ?? 1)
  return Number.isFinite(n) ? Math.round(n) : null
}

/** Today in UTC, as YYYY-MM-DD. */
export const today = () => new Date().toISOString().slice(0, 10)

/** The same day `months` earlier, held to the end of a shorter month. */
export function monthsBefore(iso, months) {
  const [y, m, d] = iso.split('-').map(Number)
  const index = y * 12 + (m - 1) - months
  const year = Math.floor(index / 12)
  const month = index - year * 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, month, Math.min(d, lastDay))).toISOString().slice(0, 10)
}

const dayAfter = (iso) => new Date(Date.parse(iso) + 864e5).toISOString().slice(0, 10)

/** Whether a recall has anything at all in a list field. */
const named = (field) => (r) => (r[field] ?? []).length > 0

export function build(all, asOf = today()) {
  const day = (r) => recallDay(r, asOf) ?? ''
  const byYear = new Map()
  for (const r of all) {
    const y = day(r).slice(0, 4)
    if (!/^\d{4}$/.test(y) || Number(y) < CHART_FIRST_YEAR) continue
    if (!byYear.has(y)) byYear.set(y, [])
    byYear.get(y).push(r)
  }

  /**
   * ONE ROW OF FIGURES, for any pile of recalls.
   *
   * The same function measures a calendar year and the last 12 months, so the
   * headline and the line it sits at the end of cannot be counted differently.
   */
  const summarise = (recalls) => {
    const blobs = recalls.map(retailerText)
    const n = blobs.length

    const retailerCounts = Object.fromEntries(
      // Both paths strip hyphens first, so the Walmart line catches the older
      // "Wal-Mart" spelling. See TRACKED for why Amazon alone stays loose.
      TRACKED.map((t) => [
        t.key,
        blobs.filter((b) => (t.loose ? b.replace(HYPHENS, '').includes(t.match) : namesRetailer(b, t.match))).length,
      ]),
    )
    const retailers = Object.fromEntries(Object.entries(retailerCounts).map(([k, c]) => [k, pct(c, n)]))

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
      origin,
      recalls: n,
      retailerFieldPopulated: pct(blobs.filter((b) => b.length > 0).length, n),
      retailers,
      /* The counts behind those, so "highest" is decided before rounding. In
         2016 two years both showed 8.1% and the first one was not the higher. */
      retailerCounts,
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
      manufacturerPct: pct(recalls.filter(named('Manufacturers')).length, n),
      importerPct: pct(recalls.filter(named('Importers')).length, n),
    }
  }

  /**
   * "NOW" IS THE LAST 12 MONTHS, NEVER THE YEAR ON THE CALENDAR.
   *
   * Every figure the page called current used to come from the newest year in
   * the feed. That is fine in December and broken in January. Replaying real
   * first-week batches as 2027, the page read "Nearly half of every consumer
   * product recall" directly above "0%, or 0 of 5", and the accuracy tests went
   * red and stayed red for 9 to 33 weeks in every year from 2019, because a
   * year that is five recalls old cannot fill a list of its ten biggest.
   *
   * It was misleading the rest of the year too. 2025 stood at 21% at the end of
   * March and finished at 31.9%.
   *
   * Twelve months never resets. Checked on every Friday since 2012, 781 of
   * them, the window never held fewer than 218 recalls.
   *
   * So the newest year is not in `series` at all. `series` is finished years
   * only, and `now` is the one place the present tense comes from. A test reads
   * the source and fails if anything goes back to taking the last year.
   */
  const dated = all.filter(day)
  const newest = dated.reduce((max, r) => (day(r) > max ? day(r) : max), '')
  const between = (after, through) => dated.filter((r) => day(r) > after && day(r) <= through)

  const years = [...byYear.keys()].sort().filter((y) => y < newest.slice(0, 4))
  const series = years.map((y) => ({ year: Number(y), ...summarise(byYear.get(y)) }))

  const yearAgo = monthsBefore(newest, 12)
  const nowRecalls = between(yearAgo, newest)
  const sole = (rs) => {
    const s = summarise(rs)
    return { recalls: s.recalls, amazonOnly: s.amazonOnly, amazonOnlyCount: s.amazonOnlyCount }
  }
  const now = {
    /* The slot it takes on the chart's year axis, one past the finished years. */
    year: Number(newest.slice(0, 4)),
    from: dayAfter(yearAgo),
    to: newest,
    ...summarise(nowRecalls),
  }

  /**
   * HOW THE 12 MONTH FIGURE IS MOVING, so the page cannot say "climbing" on the
   * strength of a line that has stopped.
   *
   * `quarters` cuts the same 12 months into four, oldest first. `sixMonthsAgo`
   * and `yearAgo` are the headline measure as it stood on those dates.
   */
  const pace = {
    yearAgo: sole(between(monthsBefore(newest, 24), yearAgo)),
    sixMonthsAgo: sole(between(monthsBefore(newest, 18), monthsBefore(newest, 6))),
    quarters: [12, 9, 6, 3].map((m) => ({
      from: dayAfter(monthsBefore(newest, m)),
      to: monthsBefore(newest, m - 3),
      ...sole(between(monthsBefore(newest, m), monthsBefore(newest, m - 3))),
    })),
  }
  /* Where the headline lands if the next three months repeat the newest three:
     the oldest piece drops out and the newest counts twice. */
  const [, second, third, newestPiece] = pace.quarters
  const ahead = [second, third, newestPiece, newestPiece]
  pace.ifItHolds = pct(
    ahead.reduce((n, q) => n + q.amazonOnlyCount, 0),
    ahead.reduce((n, q) => n + q.recalls, 0),
  )

  /* The finished year that moved most between March and December, which is the
     reason a part-finished year is not on the chart. Found rather than typed. */
  const earlyYear = series
    .filter((s) => s.year >= RATIO_FIRST_YEAR)
    .map((s) => ({
      year: s.year,
      throughMarch: sole(between(`${s.year - 1}-12-31`, `${s.year}-03-31`)).amazonOnly,
      final: s.amazonOnly,
    }))
    .sort((a, b) => Math.abs(b.final - b.throughMarch) - Math.abs(a.final - a.throughMarch))[0]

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
    if (!day(r)) continue
    const y = Number(day(r).slice(0, 4))
    if (!perYear.has(y)) perYear.set(y, [])
    perYear.get(y).push(r)
  }
  const allYears = [...perYear.keys()].sort((a, b) => a - b)
  const populated = (rs) => pct(rs.filter((r) => retailerText(r).length > 0).length, rs.length)

  /*
   * First year the field is reliable, and reliable in every year after it, so a
   * single good year early on cannot be mistaken for the start of the record.
   *
   * DECIDED ON THE YEARS THROUGH 2025, and later ones do not reopen it.
   *
   * CPSC fills the retailer field in after a notice goes up, so new recalls run
   * soft for a while. On 2026-09-03 five of them took the year from 99.0% to
   * 97.8% inside an hour. Because the test reads "this year AND every year after
   * it", that one soft year at the END disqualified every candidate before it
   * and took the build down. Seven blank notices a year would be enough.
   *
   * Where a 22 year old record became usable is not a question this week's
   * notices can change. Newer years answer to the floor instead: assertSane stops
   * the build if any year, or the last 12 months, falls under 95%. The figure
   * /method prints is the lowest settled year, whatever that turns out to be. A
   * year counts as settled 90 days after it ends.
   */
  const startYears = allYears.filter((y) => y <= 2025)
  const settledBy = new Date(Date.parse(newest) - 90 * 864e5).toISOString().slice(0, 10)
  const settledYears = allYears.filter((y) => `${y}-12-31` <= settledBy)
  const firstReliableYear = startYears.find(
    (y, i) => startYears.slice(i).every((z) => (populated(perYear.get(z)) ?? 0) >= 99),
  )
  if (firstReliableYear === undefined) {
    throw new Error(
      'No year has a 99% populated retailer field that holds for every later year, so the ' +
        'chart has no honest starting point. Retailer field by year: ' +
        startYears.map((y) => `${y}=${populated(perYear.get(y))}%`).join(' '),
    )
  }
  const preReliable = all.filter(
    (r) => day(r) && Number(day(r).slice(0, 4)) < firstReliableYear,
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
    settledThrough: settledYears.at(-1),
    settledMinRetailerPct: Math.min(
      ...settledYears.filter((y) => y >= CHART_FIRST_YEAR).map((y) => populated(perYear.get(y))),
    ),
  }

  // Field coverage, published on the methodology page including the failures.
  const scope = all.filter((r) => day(r) && Number(day(r).slice(0, 4)) >= COVERAGE_FIRST_YEAR)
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
  const trend = {
    manufacturer: [...series, now].map((s) => ({ year: s.year, pct: s.manufacturerPct })),
    importer: [...series, now].map((s) => ({ year: s.year, pct: s.importerPct })),
  }

  /**
   * A claim we do NOT make, computed so the page can say why.
   *
   * The obvious follow-on from "manufacturer identification is collapsing" is
   * "because these are anonymous marketplace sellers". Tested, and it fails.
   * Aggregated it looks convincing, but the gap is a time artifact: Amazon-only
   * recalls cluster in the recent years where manufacturer coverage is low for
   * everyone. Compared inside the same year and then combined, 2004 to 2026, the
   * difference is not significant (Mantel-Haenszel odds ratio 0.89, p = 0.22).
   *
   * Two 12 month windows back to back, rather than "the two latest years". In
   * January the latest year and the last 12 months are nearly the same recalls,
   * so quoting both would be quoting one number twice.
   */
  const known = (rs) => pct(rs.filter(named('Manufacturers')).length, rs.length)
  const isSole = (r) => {
    const b = retailerText(r)
    // namesRetailer, not b.includes, so this "Amazon-only" matches the one the
    // headline and the origin split use. A public repo that says "go check it
    // yourself" cannot define its central term three different ways.
    return b.includes('amazon') && !OTHER_RETAILERS.some((o) => namesRetailer(b, o))
  }
  const makerNamed = (rs) => {
    const amz = rs.filter(isSole)
    const rest = rs.filter((r) => !isSole(r))
    return {
      amazonOnly: { n: amz.length, manufacturerKnown: known(amz) },
      everythingElse: { n: rest.length, manufacturerKnown: known(rest) },
    }
  }
  const manufacturerTest = {
    last12: makerNamed(nowRecalls),
    prior12: makerNamed(between(monthsBefore(newest, 24), yearAgo)),
  }

  /**
   * The biggest recalls of the last 12 months, by units, with their photography.
   *
   * NumberOfUnits is prose, not a number: "About 1,719,995" or
   * "About 1,500,000 (In addition, about 43,700 were sold in Canada)". We take
   * the FIRST figure only, which is the US count, and keep the original string
   * so the page can show what it parsed from. Anything unparseable is dropped
   * rather than guessed at.
   */

  /**
   * A recall as a row on the page, or null when it is not fit to be one yet.
   *
   * CPSC sometimes posts the shell of a notice before the text is written. On
   * 2026-09-03 one arrived with a photograph and no product name and no remedy,
   * so /check listed a nameless row. A row needs a photograph, a name, a link, and
   * something to tell the reader to do, either the instruction or its one-word
   * tag. Until then it is left out, and it comes back by itself on the first
   * rebuild after CPSC fills it in.
   *
   * Both lists go through here. Each used to have its own copy with its own idea
   * of what was good enough, so one half-written notice could slip into a list
   * and fail the accuracy tests, which stops the whole site updating.
   */
  const toRow = (r) => {
    const products = r.Products ?? []
    const image = (r.Images ?? [])[0]
    const remedy = remedyOf(r)
    /* A notice with an address CPSC typed wrong still belongs in the list. It
       just shows without a link. */
    if (!image?.URL || !products[0]?.Name || !r.URL) return null
    if (!remedy.remedy && !remedy.remedyOption) return null
    const units = products.map((p) => parseUnits(p.NumberOfUnits)).filter((n) => n != null)
    const max = units.length ? Math.max(...units) : null
    return {
      /* CPSC's own id. Four pairs of different recalls share one address. */
      id: r.RecallID ?? null,
      title: r.Title ?? '',
      /* Who recalled it, from the front of CPSC's own headline: "Conair Expands
         Recall of Cuisinart Grill Brushes". Three of the five biggest rows read
         "Metal Wire Bristle Grill Brushes" and nothing on screen told them apart. */
      firm: ((r.Title ?? '').match(/^(.+?)\s+(?:Expands?|Reannounces?|Recalls?|Announces?)\b/) ?? [])[1] ?? '',
      product: products[0].Name,
      units: max,
      unitsRaw:
        max == null
          ? ''
          : products.find((p) => parseUnits(p.NumberOfUnits) === max)?.NumberOfUnits ?? '',
      date: day(r),
      // At least one CPSC image URL ships with a literal space in the filename.
      // Browsers cope, most other clients do not, so encode it here.
      image: image.URL.replace(/ /g, '%20'),
      imageCaption: image.Caption ?? '',
      url: cleanUrl(r.URL),
      retailerText: (r.Retailers ?? [])[0]?.Name ?? '',
      hazard: (r.Hazards ?? [])[0]?.Name ?? '',
      ...remedy,
    }
  }

  /* Ten, and never the same recall twice, even if the feed lists one twice. Id
     and address together: four pairs of different recalls share an address, and
     a different recall under a repeated id still gets its row. */
  const firstTen = (rows) => {
    const seen = new Set()
    const key = (r) => `${r.id}|${r.url}`
    return rows.filter((r) => !seen.has(key(r)) && seen.add(key(r))).slice(0, 10)
  }

  const biggest = firstTen(
    nowRecalls
      .map(toRow)
      .filter((r) => r?.units != null)
      .sort((a, b) => b.units - a.units),
  )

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
   * What a row does need is in `toRow`, above.
   */
  const recent = firstTen(
    scope
      .map(toRow)
      .filter(Boolean)
      .sort((a, b) => b.date.localeCompare(a.date)),
  )

  /* No build timestamp in the payload, deliberately. It made every run differ
     from the last, so the weekly job committed every week whether or not a
     single figure had moved. The data vintage is newestRecallDate and the run
     time is the commit date; a field that only records "I ran" is noise that
     defeats change detection. */
  return {
    /* The words the headline, the tab, the link previews and the share card all
       use. Worked out once, here, because the same threshold used to be written
       in three files. */
    headline: describeShare(now.amazonOnly),
    now,
    pace,
    earlyYear,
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
    newestRecallDate: newest,
    chartedTotal: dated.filter((r) => Number(day(r).slice(0, 4)) >= CHART_FIRST_YEAR).length,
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

export function assertSane(d, previous) {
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

  /* The window is checked alongside the years. 218 is the fewest recalls any 12
     month window has held since 2012, so under 100 means the dates are wrong. */
  if (d.now.recalls < 100) problems.push(`only ${d.now.recalls} recalls in the last 12 months`)

  for (const y of [...d.series, { ...d.now, year: 'last 12 months' }]) {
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
