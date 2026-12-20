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
import { build, monthsBefore } from './figures.mjs'
import { describeShare, oneIn } from './headline.mjs'

type Recall = { RecallDate?: string; URL?: string; Retailers?: Array<{ Name?: string }> }
const PATH = join(process.cwd(), 'data', 'cpsc-recalls.json')
const raw: Recall[] = existsSync(PATH) ? JSON.parse(readFileSync(PATH, 'utf8')) : []
const day = (r: Recall) => (r.RecallDate ?? '').slice(0, 10)

describe.skipIf(!raw.length)('a new year does not empty the page', () => {
  const next = Math.max(...raw.map((r) => Number(day(r).slice(0, 4)) || 0)) + 1
  const today = build(raw)
  const january = (from: number) =>
    raw
      .filter((r) => day(r) >= `${from}-01-01` && day(r) <= `${from}-01-10`)
      .map((r) => ({ ...r, RecallDate: r.RecallDate!.replace(String(from), String(next)) }))

  /* 2022 and 2023 opened with no Amazon-only recall at all, 2025 with three of
     its first five. Those are the two ways it goes wrong. */
  it.each([2022, 2023, 2025, 2026])('opening like January %i', (from) => {
    const opening = january(from)
    expect(opening.length).toBeGreaterThan(0)
    expect(opening.length).toBeLessThan(40)

    const d = build([...raw, ...opening])

    /* The newest handful must not be able to swing the headline. */
    expect(d.now.recalls).toBeGreaterThan(200)
    expect(Math.abs(d.now.amazonOnly - today.now.amazonOnly)).toBeLessThan(5)
    expect(d.headline).toEqual(describeShare(d.now.amazonOnly))
    /* The year that just ended joins the finished ones. The new one waits. */
    expect(d.series.at(-1).year).toBe(next - 1)
    expect(d.now.year).toBe(next)
    expect(d.biggest.length).toBe(10)
    expect(d.windowContext.firstReliableYear).toBe(2004)
  })

  it('late December notices still being filled in do not stop the build', () => {
    /* CPSC left 4% of the year blank for two weeks in September 2026. */
    const blank = new Set(
      raw.filter((r) => day(r).startsWith(String(next - 1))).sort((a, b) => day(b).localeCompare(day(a)))
        .slice(0, 24),
    )
    const soft = raw.map((r) => (blank.has(r) ? { ...r, Retailers: [] } : r))
    expect(() => build([...soft, ...january(2026)])).not.toThrow()
  })
})

describe('the headline words', () => {
  it.each([
    [60.9, 'More than half'], [55, 'More than half'], [54.9, 'Half'], [50, 'Half'],
    [49.9, 'Nearly half'], [45, 'Nearly half'], [44.9, 'Over 40%'], [40, 'Over 40%'],
    [39.9, 'Over a third'], [34, 'Over a third'], [30, 'Over a quarter'], [20, 'About 20%'],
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
