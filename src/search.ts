/**
 * Search over the CPSC recall index.
 *
 * The whole design of this file follows from one measured fact: matching on
 * product names alone returns ZERO results for "button battery" when three
 * recalls exist, zero for "drowning" against 116, and two for "tip-over"
 * against 123. CPSC writes product names as catalogue entries ("Laziza
 * Dressers"), so the hazard almost never appears in them.
 *
 * So the haystack spans the product name, the notice title and the hazard. The
 * title is not stored separately; it lives inside the URL slug the index has to
 * carry anyway, see `norm` below.
 *
 * But a hit in the hazard text is a much weaker claim than a hit in the product
 * name, and flattening the two into one ranked list would present a guess as an
 * answer. Every result therefore carries HOW it was found, and the page renders
 * the tiers apart.
 */

export type Row = {
  /** Remedy tag: Refund, Repair, Replace. Present on 49% of records. */
  o?: string
  /** Product name(s), joined. */
  n: string
  /** Hazard description. */
  h: string
  /** Recall date, YYYY-MM-DD. */
  y: string
  /** URL path, relative to the prefix stored alongside. */
  u: string
  /** UPCs, space separated. Present on about 4.6% of records. */
  c?: string
}

export type Index = { prefix: string; rows: Row[] }

/** How a record was matched. Ordered strongest first, and rendered separately. */
export type Strength = 'exact' | 'strong' | 'possible'

export type Hit = { row: Row; strength: Strength; i: number }

export type Results = {
  query: string
  /** CAPPED at `limit`. Never report this as "how many recalls matched". */
  hits: Hit[]
  /**
   * How many records actually matched, before the cap.
   *
   * This did not exist, and its absence was a real defect rather than a missing
   * nicety. The page read the number of RENDERED rows and printed it as the
   * finding, so a search for "stroller" announced "40 notices mention
   * 'stroller'" when 111 did. 40 was the render limit.
   *
   * It also contradicted itself on screen, because the per-tier `counts` below
   * were tallied on the full set: the summary said 40 and a group heading a
   * dozen lines lower said 111.
   *
   * A page whose entire argument is that a truncated view must not be presented
   * as a complete one cannot round its own search results down in silence.
   */
  total: number
  /** Only populated when `hits` is empty: records sharing SOME of the terms. */
  related: Hit[]
  /** Tallied on the FULL match set, not on the capped `hits`. */
  counts: Record<Strength, number>
}

/**
 * PUNCTUATION BECOMES SPACE, on the haystack and the query alike.
 *
 * The notice title is not stored. It arrives inside the URL slug, which the
 * index has to carry anyway so results can link out, and shipping both was
 * paying twice for the same words. But a slug writes "Fisher-Price" as
 * "Fisher Price", so matching raw text lost 63% of the hits for a hyphenated
 * query.
 *
 * Normalising both sides fixes that and is better than what it replaced:
 * "tip-over" and "tip over" now return the same 191 notices, where before they
 * returned 123 and 82 depending on which way the reader happened to type it.
 */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** The slug carries the notice title. Strip the leading year to read it back. */
export const titleFromUrl = (u: string) => u.replace(/^\d{4}\//, '').replace(/-+/g, ' ').trim()

/**
 * Prepared haystacks, computed once per index load rather than per keystroke.
 * the corpus is small enough that plain substring matching stays well under
 * a frame, so there is no inverted index to keep in sync and nothing to get
 * subtly wrong about stemming.
 */
export type Prepared = {
  row: Row
  name: string
  rest: string
  /** The notice title alone, which is the front of `rest`. */
  title: string
  /** Both again with the spaces out, for "powerbank" against "power bank". */
  nameSquashed: string
  restSquashed: string
  upc: string
  /** Position in the index, so results can reach the parallel image array
      without a linear scan per rendered row. */
  i: number
}

export function prepare(index: Index): Prepared[] {
  return index.rows.map((row, i) => {
    const name = ` ${norm(row.n)} `
    const title = ` ${norm(titleFromUrl(row.u))} `
    const rest = ` ${norm(`${titleFromUrl(row.u)} ${row.h}`)} `
    return {
      row, i, name, rest, title,
      nameSquashed: name.replaceAll(' ', ''),
      restSquashed: rest.replaceAll(' ', ''),
      upc: row.c ?? '',
    }
  })
}

/**
 * WHAT COUNTS AS THE SAME WORD, because a shopper and a press office do not
 * spell alike and a miss here reads as "this was never recalled".
 *
 * Measured on the 10,144 notices before this existed: "powerbank" found 1 and
 * "power bank" 36. "strollers" found 104 and "stroller" 121. "e-bike" found 169,
 * most of them ordinary bicycles, because the "e" was matched as a letter and
 * every notice has one.
 *
 * So each word is looked for as typed, as its plural or singular, and split or
 * joined at one space. A one or two letter word has to be a whole word, unless
 * it is the last one, which may still be half typed.
 *
 * Needles are matched against text padded with spaces, so a leading space means
 * "at the start of a word".
 */
/** Literal text, or a pattern where a word or two can sit in between. */
type Needle = string | RegExp

type Word = {
  /** As typed, and what CPSC calls the same thing. */
  needles: Needle[]
  /** The plural or singular. Looked for in product names and notice titles only:
      in the hazard, "gas cans" found every notice where gas can leak, and
      "shorts" every electrical short. */
  forms: string[]
  /** The same word with its spaces out, the cheap test for whether to look for
      it with one space put back somewhere. */
  joined: string[]
  splits: string[]
}
export type Query = { words: Word[]; pairs: Array<{ at: number; needles: Needle[] }> }

/** The other ways one word might be written: "batteries" and "battery". */
function otherForms(word: string): string[] {
  if (word.length < 4 || NOT_PLURAL.has(word)) return []
  if (/[^aeiou]ies$/.test(word)) return [`${word.slice(0, -3)}y`]
  if (/(?:ss|sh|ch|x|z)es$/.test(word)) return [word.slice(0, -2)]
  if (/[^aeious]y$/.test(word)) return [`${word.slice(0, -1)}ies`]
  if (/[^sui]s$/.test(word)) return [word.slice(0, -1)]
  return []
}

/**
 * Where CPSC's word is a different word. Short on purpose: each one is a pair
 * somebody would call the same object, checked against the notices. It is not a
 * thesaurus, because a loose match here is a wrong answer about safety.
 */
const SAME_THING: Record<string, Needle[]> = {
  /* Up to two words between, for "Electric Folding Bicycles" and "Electric Kick
     Scooters". */
  ebike: [/ electric(?: [a-z0-9]+){0,2} bi(?:ke|cycle)/],
  escooter: [/ electric(?: [a-z0-9]+){0,2} scooter/, ' kickscooter'],
  hoverboard: [' self balancing scooter'],
  fridge: [' refrigerator'],
  co: [' carbon monoxide'],
  ac: [' air condition'],
  rc: [' remote control'],
  atv: [' all terrain vehicle'],
  tv: [' television'],
}

/* Ends like a plural and is its own word. */
const NOT_PLURAL = new Set(['glasses', 'lens'])

/** "powerbank" as "power bank". The second half keeps three letters or more. */
function splits(word: string): string[] {
  if (word.length < 5) return []
  return Array.from({ length: word.length - 3 }, (_, i) => `${word.slice(0, i + 1)} ${word.slice(i + 1)}`)
}

/** Nobody types twelve words into this. A link can, and each one is a full scan. */
const MAX_WORDS = 12

export function compile(rawQuery: string): Query {
  const typed = norm(rawQuery).split(' ').filter(Boolean).slice(0, MAX_WORDS)
  const words = typed.map((word, i) => {
    const asTyped = word.length > 2 ? word : i === typed.length - 1 ? ` ${word}` : ` ${word} `
    const forms = [word, ...otherForms(word)]
    const split = forms.filter((f) => f.length > 4)
    return {
      needles: [asTyped, ...forms.flatMap((f) => SAME_THING[f] ?? [])],
      /* The other form has to be a whole word. Found anywhere, "tables" matched
         portable and "dresses" matched dresser. */
      forms: forms.slice(1).map((f) => ` ${f} `),
      joined: split,
      splits: split.flatMap(splits).map((f) => ` ${f}`),
    }
  })
  const pairs = typed.slice(1).flatMap((word, at) => {
    const joined = typed[at] + word
    if (joined.length < 4) return []
    const forms = [joined, ...otherForms(joined)]
    return [{ at, needles: [...forms.map((f) => ` ${f}`), ...forms.flatMap((f) => SAME_THING[f] ?? [])] }]
  })
  return { words, pairs }
}

const any = (needles: Needle[], text: string) =>
  needles.some((n) => (typeof n === 'string' ? text.includes(n) : n.test(text)))

/** Whether one word of the query is in this text. `squashed` is it without spaces.
    `named` is the text that names the product, where a plural also counts. */
function has(q: Query, i: number, text: string, squashed: string, named: string): boolean {
  const word = q.words[i]
  if (any(word.needles, text)) return true
  if (any(word.forms, named)) return true
  if (any(word.joined, squashed) && any(word.splits, text)) return true
  return q.pairs.some(({ at, needles }) => (at === i || at + 1 === i) && any(needles, text))
}

/** A link from the index, which stores CPSC's own addresses without their shared start. */
export const absolute = (prefix: string, path: string) =>
  /^https?:\/\//i.test(path) ? path : prefix + path

/** A digit run long enough to be a real barcode rather than a model number. */
const looksLikeUPC = (q: string) => /^\d{8,14}$/.test(q.replace(/[\s-]/g, ''))

export function search(prepared: Prepared[], rawQuery: string, limit = 40): Results {
  const query = norm(rawQuery)
  const empty: Results = { query, hits: [], total: 0, related: [], counts: { exact: 0, strong: 0, possible: 0 } }
  if (query.length < 2) return empty

  const compiled = compile(rawQuery)
  const hits: Hit[] = []

  // A barcode is the only identifier that can confirm the exact item, so it is
  // checked first and on its own. It almost never fires: CPSC records a UPC on
  // about one recall in twenty.
  if (looksLikeUPC(query)) {
    const digits = query.replace(/[\s-]/g, '')
    for (const p of prepared) {
      if (p.upc && p.upc.includes(digits)) hits.push({ row: p.row, strength: 'exact', i: p.i })
    }
    if (hits.length) {
      /* Not sliced: a barcode match is by definition a handful of records, so
         total and hits.length are the same number here. Stated explicitly
         rather than left implicit, because this is the second return path and
         the first one is where the count bug lived. */
      return { query, hits, total: hits.length, related: [], counts: tally(hits) }
    }
  }

  for (const p of prepared) {
    let inName = true
    let matched = true
    /* Stops at the first word the notice does not have, which for most notices is
       the first word. */
    for (let i = 0; i < compiled.words.length; i++) {
      if (has(compiled, i, p.name, p.nameSquashed, p.name)) continue
      inName = false
      if (has(compiled, i, p.rest, p.restSquashed, p.title)) continue
      matched = false
      break
    }
    // Every word present, in the name, or spread across the name and the notice.
    if (matched) hits.push({ row: p.row, strength: inName ? 'strong' : 'possible', i: p.i })
  }

  // Rows arrive newest first from the build, so a stable sort by tier alone
  // keeps recency inside each tier without a second comparison.
  const rank: Record<Strength, number> = { exact: 0, strong: 1, possible: 2 }
  hits.sort((a, b) => rank[a.strength] - rank[b.strength])

  /*
   * Nothing matched every term. Rather than an empty page, fall back to records
   * matching ANY term, clearly labelled as related. This is the difference
   * between "I found nothing" and "I found nothing, and here is the nearest
   * thing the record does contain", which is the more honest answer and the
   * more useful one.
   */
  const related: Hit[] = []
  if (!hits.length && compiled.words.length > 1) {
    const long = query.split(' ').slice(0, compiled.words.length).map((w) => w.length > 2)
    for (const p of prepared) {
      const some = long.some((ok, i) =>
        ok && (has(compiled, i, p.name, p.nameSquashed, p.name) || has(compiled, i, p.rest, p.restSquashed, p.title)))
      if (some) related.push({ row: p.row, strength: 'possible', i: p.i })
      if (related.length === 12) break
    }
  }

  /* `total` and `counts` are both taken from `hits` BEFORE the slice. The
     rendered list is capped for the browser's sake; the reported number is not. */
  return { query, hits: hits.slice(0, limit), total: hits.length, related, counts: tally(hits) }
}

function tally(hits: Hit[]): Record<Strength, number> {
  const c: Record<Strength, number> = { exact: 0, strong: 0, possible: 0 }
  for (const h of hits) c[h.strength]++
  return c
}

/**
 * Case-insensitive highlighting, returned as segments so React can style them.
 *
 * Built from the same needles the search used. Highlighting only what was typed
 * would list a "power bank" for "powerbank" and mark nothing on it, which looks
 * like a wrong result.
 */
export function segments(text: string, query: string): Array<{ s: string; hit: boolean }> {
  const { words, pairs } = compile(query)
  const needles = [...pairs.flatMap((p) => p.needles), ...words.flatMap((w) => [...w.needles, ...w.forms, ...w.splits])]
  if (!needles.length) return [{ s: text, hit: false }]
  const patterns = [...new Set(needles.map((n) => (typeof n === 'string' ? n : n.source)))]
    .sort((a, b) => b.length - a.length)
    /* norm() leaves only letters, digits and spaces, so there is nothing here to
       escape, and the patterns above are written the same way. A space stands for
       whatever punctuation the original text had. */
    .map((n) =>
      (n.startsWith(' ') ? '(?<![a-z0-9])' : '') +
      n.trim().replace(/ /g, '[^a-z0-9]+') +
      (n.endsWith(' ') ? '(?![a-z0-9])' : ''),
    )
  return text
    .split(new RegExp(`(${patterns.join('|')})`, 'gi'))
    .map((s, i) => ({ s, hit: i % 2 === 1 }))
    .filter(({ s }) => s !== '')
}
