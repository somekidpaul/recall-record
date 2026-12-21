import data from './data/recalls.json'

/**
 * WHERE THE SITE GETS THE PRESENT TENSE FROM.
 *
 * `data.series` is finished calendar years. `now` is the last 12 months. Every
 * component used to reach for the last year in the series by itself, nine of
 * them, and in January that year is five recalls old. They read these instead,
 * and data.test.ts fails if any file goes back to taking the last item.
 */
export const { now, pace } = data
export const first = data.series[0]

/** Finished years and then the last 12 months: what the chart draws. */
export const points = [...data.series, now]
export type Point = (typeof points)[number]

/* Growth is measured from here. Amazon is 0% in 2004, so there is nothing to
   divide by. */
export const ratio = data.series.find((s) => s.year === data.ratioFirstYear)!

export const isNow = (p: Point) => p === now
export const pointName = (p: Point) => (isNow(p) ? 'Last 12 months' : String(p.year))
/** For an axis tick or a sparkline end, where there is room for three letters. */
export const tickName = (p: { year: number }) =>
  p.year === now.year ? 'Now' : `’${String(p.year).slice(2)}`

export const round1 = (n: number) => Math.round(n * 10) / 10

/** 2025-12-18 as "December 18, 2025", in the date's own time zone. */
export const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  })

/**
 * Which way the 12 month figure is going, in words that stay true when it turns.
 *
 * The heading said "Amazon is climbing" through a stretch where three-month
 * pieces of the same data ran 52.9%, 46.6%, 42.2% and 43%.
 */
export function paceWords(yearAgo: number, sixMonthsAgo: number, today: number) {
  const recent = today - sixMonthsAgo
  const before = sixMonthsAgo - yearAgo
  if (recent < -1) return 'The share has come down lately.'
  if (recent <= 1) return 'The share has levelled off lately.'
  if (before < -1) return 'The share has picked back up lately.'
  if (before <= 1) return 'The share is climbing again.'
  if (recent < before / 2) return 'The climb has slowed lately.'
  return 'The share is still climbing.'
}

type Year = (typeof data.series)[number]
type Store = keyof Year['retailerCounts']

/** The year a store's share was highest, decided on counts, not rounded shares. */
export const peakOf = (series: Year[], store: Store) =>
  series.reduce((a, b) =>
    b.retailerCounts[store] / b.recalls > a.retailerCounts[store] / a.recalls ? b : a,
  )
