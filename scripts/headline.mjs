/**
 * Turns a share into the words the site leads with.
 *
 * ONE COPY. The page, the meta tags and the share card each had their own, and
 * all three read `>= 50 ? 'Half' : 'Nearly half'`. That has no bottom: 20% and 0%
 * are both "Nearly half". It never showed because the number had never been low,
 * and the first recalls of a new year would have printed it.
 *
 * Every band rounds down or names a floor, so the words can undersell the number
 * printed beside them and never oversell it. "Nearly half" starts at 45.
 */
const SMALL = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
  'nineteen', 'twenty', 'twenty-one', 'twenty-two', 'twenty-three', 'twenty-four',
  'twenty-five',
]

/** 5.2 becomes "one in nineteen". */
export const oneIn = (share) => {
  const n = Math.round(100 / share)
  return `one in ${SMALL[n] ?? n}`
}

/**
 * `quantity` opens a sentence ("Nearly half of every recall..."), `ratio` sits
 * inside one ("now it is nearly one in two").
 */
export function describeShare(share) {
  if (!Number.isFinite(share) || share < 0 || share > 100) throw new Error(`not a share: ${share}`)
  if (share >= 55) return { quantity: 'More than half', ratio: 'more than one in two' }
  if (share >= 50) return { quantity: 'Half', ratio: 'one in two' }
  if (share >= 45) return { quantity: 'Nearly half', ratio: 'nearly one in two' }
  if (share >= 40) return { quantity: 'Over 40%', ratio: 'more than two in five' }
  if (share >= 34) return { quantity: 'Over a third', ratio: 'more than one in three' }
  if (share >= 26) return { quantity: 'Over a quarter', ratio: 'more than one in four' }
  if (share < 1) return { quantity: 'Almost none', ratio: 'almost none' }
  return { quantity: `About ${Math.floor(share)}%`, ratio: `about ${oneIn(share)}` }
}
