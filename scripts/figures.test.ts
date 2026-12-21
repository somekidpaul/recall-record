/**
 * Feeds the build dates that have not happened yet.
 *
 * Nothing else here could have caught the January problem, because every other
 * test looks at today's data. This takes real first weeks of past Januaries,
 * moves them to next year, and checks that the page would still make sense.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, cleanUrl, monthsBefore, parseUnits, recallDay } from './figures.mjs'
import { describeShare, oneIn } from './headline.mjs'

type Recall = { RecallDate?: string; URL?: string; Retailers?: Array<{ Name?: string }> }
const PATH = join(process.cwd(), 'data', 'cpsc-recalls.json')
const raw: Recall[] = existsSync(PATH) ? JSON.parse(readFileSync(PATH, 'utf8')) : []
const day = (r: Recall) => (r.RecallDate ?? '').slice(0, 10)

/**
 * PINNED TO THE END OF 2025, so this reads the same on any day it runs.
 *
 * The first version took "next year" from the newest recall in the live feed.
 * On the first refresh of 2027 that would have become 2028, the window would
 * have held five recalls, and this test would have frozen the site every January
 * while claiming to prevent it.
 */
const LAST = 2025
const NEXT = LAST + 1

describe.skipIf(!raw.length)('a new year does not empty the page', () => {
  const upToNewYear = raw.filter((r) => day(r) <= `${LAST}-12-31`)
  const january = (from: number) =>
    raw
      .filter((r) => day(r) >= `${from}-01-01` && day(r) <= `${from}-01-10`)
      .map((r) => ({ ...r, RecallDate: r.RecallDate!.replace(String(from), String(NEXT)) }))
  const before = raw.length ? build(upToNewYear) : null

  /* 2022 and 2023 opened with no Amazon-only recall at all, 2025 with three of
     its first five. Those are the two ways it goes wrong. */
  it.each([2022, 2023, 2025])('opening like January %i', (from) => {
    const opening = january(from)
    expect(opening.length).toBeGreaterThan(0)
    expect(opening.length).toBeLessThan(40)
    const d = build([...upToNewYear, ...opening])

    /* The newest handful must not be able to swing the headline. */
    expect(d.now.recalls).toBeGreaterThan(200)
    expect(Math.abs(d.now.amazonOnly - before.now.amazonOnly)).toBeLessThan(5)
    expect(d.headline).toEqual(describeShare(d.now.amazonOnly))
    /* The year that just ended joins the finished ones. The new one waits. */
    expect(d.series.at(-1).year).toBe(LAST)
    expect(d.now.year).toBe(NEXT)
    expect(d.biggest.length).toBe(10)
    expect(d.windowContext.firstReliableYear).toBe(2004)
  })

  it('notices CPSC has not finished filling in do not stop the build', () => {
    /* It left 4% of 2026 blank for two weeks that September. Here the same share
       is still blank when the year turns over. Pinned like the rest. */
    const through2026 = raw.filter((r) => day(r) <= '2026-12-17')
    const blank = new Set(
      through2026.filter((r) => day(r).startsWith('2026'))
        .sort((a, b) => day(b).localeCompare(day(a))).slice(0, 23),
    )
    const soft = through2026.map((r) => (blank.has(r) ? { ...r, Retailers: [] } : r))
    const opening = january(2023).map((r) => ({ ...r, RecallDate: r.RecallDate.replace('2026', '2027') }))
    /* Fetched the morning after that opening week, as the build would be. */
    const d = build([...soft, ...opening], '2027-01-11')
    expect(d.series.at(-1).year).toBe(2026)
    expect(d.series.at(-1).retailerFieldPopulated).toBeLessThan(99)
    expect(d.windowContext.firstReliableYear).toBe(2004)
    expect(d.now.retailerFieldPopulated).toBeGreaterThanOrEqual(95)
  })
})

describe('the headline words', () => {
  it.each([
    [60.9, 'More than half'], [55, 'More than half'], [54.9, 'Half'], [50, 'Half'],
    [49.9, 'Nearly half'], [45, 'Nearly half'], [44.9, 'Over 40%'], [40.1, 'Over 40%'],
    [40, 'Over a third'], [34, 'Over a third'], [30, 'Over a quarter'], [20, 'About 20%'],
    [0, 'Almost none'],
  ])('%s%% reads "%s"', (share, words) => expect(describeShare(share).quantity).toBe(words))

  it('refuses something that is not a share', () => {
    expect(() => describeShare(null as unknown as number)).toThrow()
    expect(() => describeShare(NaN)).toThrow()
  })

  it('writes the baseline as words', () => expect(oneIn(5.2)).toBe('one in nineteen'))
})

describe('counting back months', () => {
  it.each([
    ['2026-12-17', 12, '2025-12-17'], ['2027-01-07', 6, '2026-07-07'],
    ['2026-03-31', 1, '2026-02-28'], ['2028-02-29', 12, '2027-02-28'], ['2026-01-15', 24, '2024-01-15'],
  ])('%s less %i months is %s', (from, months, to) => expect(monthsBefore(from, months)).toBe(to))
})

/* Fixed examples only. A version of this read the live index, which meant one
   new kind of typo at CPSC would have stopped the weekly update. */
describe('notice links', () => {
  const good = 'https://www.cpsc.gov/Recalls/2026/Acme-Recalls-Lamps'
  it.each([
    good, good.replace('www.', ''), good.replace('https', 'hhttps'), good.replace('//', '/'),
    good.replace('https', 'http'), good.replace('//', ''), good.replace('https://', ''),
    good.replace('https:', 'https'), good.replace('https', 'ttps'), good.replace('www', 'wwww'),
    good.replace('https://www', 'HTTPS://WWW'), `${good} https://www.cpsc.gov`, `${good}\thttps://www.cpsc.gov/Recalls`, good.replace('.gov/', '.gov:443/'), good.replace('.gov/', '.gov./'),
    `  ${good} `, `2026/Acme${good}`,
  ])('"%s" comes out right', (url) => expect(cleanUrl(url)).toBe(good))

  it.each([
    'https://www.cpsc.gov/Recalls/1977/httpwwwcpscgovcpscpubprerelprhtml7777033html',
    'https://www.saferproducts.gov/PublicSearch/Detail?ReportId=1', 'https://onsafety.cpsc.gov/blog/1',
    `${good}?ref=https://www.cpsc.gov/`, `${good}#cpsc.gov/b`, 'https://www.cpsc.gov/content/acme-lamps', `${good}/cpsc.gov/b`,
    'https://www.cpsc.gov/Recalls/2024/Amer Sports Winter & Outdoor Recalls Ski Touring Bindings',
  ])('%s is left alone', (url) => expect(cleanUrl(url)).toBe(url))

  /* No link beats a dead one, or one labelled "Read the notice" that opens
     something else. */
  it.each([
    'see press release', 'https://www.cpcs.gov/Recalls/2026/a', 'https://www.cspc.gov/Recalls/2026/a',
    'https://www.cpsc.gove/Recalls/2026/a', 'https://www.cpsc.gov@evil.com/Recalls/a',
    'https://cpsc.gov.evil.com/Recalls/a', 'https://evil.com/?u=https://www.cpsc.gov/', 'javascript:alert(1)//cpsc.gov',
    'javascript://www.saferproducts.gov/%0aalert(1)', 'ftp://www.cpsc.gov.example/Recalls/a',
  ])('"%s" gets no link', (url) => expect(cleanUrl(url)).toBe(''))

  it('a missing link stays empty', () => expect(cleanUrl(undefined)).toBe(''))
})

describe('the one date rule', () => {
  const at = (RecallDate?: string) => recallDay({ RecallDate }, '2026-12-19')
  it.each([['2026-12-17T00:00:00', '2026-12-17'], ['2026-12-19', '2026-12-19'], ['2024-02-29', '2024-02-29']])(
    '%s counts as %s', (d, want) => expect(at(d)).toBe(want))
  it.each([undefined, '', 'N/A', 'TBD', '2026-02-30', '2025-02-29', '2026-12-20', '2062-12-17', '12/17/2026'])(
    '%s does not count', (d) => expect(at(d)).toBe(null))
})

/* Real CPSC wording, answers written by hand. */
describe('unit counts', () => {
  it.each([
    ['About 31.5 million (In addition, about 782,914 were sold in Canada)', 31_500_000],
    ['About 6.3 million', 6_300_000], ['5.9 million', 5_900_000], ['About 10.2 million', 10_200_000],
    ['About 1.7 million (In addition, about 96,000 were sold in Canada)', 1_700_000],
    ['About 5.8 million Stainless King Food Jars and about 2.3 million Sportsman Food & Beverage Bottles', 5_800_000],
    ['About 4,477,655', 4_477_655], ['About 2,700 (in addition, 300 in Canada)', 2_700],
    ['About 109 in the United States and 12 in Canada', 109], ['More than 2 Million', 2_000_000],
    ['About 8', 8], ['About 1,200 (This recall was first announced in May 2019)', 1_200],
  ])('"%s" is %i', (s, n) => expect(parseUnits(s)).toBe(n))
  it.each(['', 'Unknown', undefined, '(In addition, 300 were sold in Canada)'])('"%s" is no count', (s) => expect(parseUnits(s)).toBe(null))
})
