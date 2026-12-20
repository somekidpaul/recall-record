# The Recall Record

A weekly visual record of US consumer product recalls, built from CPSC public-domain data.

**Live at [recallrecord.com](https://recallrecord.com)**

## The finding

Nearly half of every US consumer product recall over the last 12 months names
Amazon and no other major retailer. In 2015 it was about one in nineteen.

The obvious objection is that e-commerce simply grew. It does not hold. Online
selling overall roughly doubled over the same period while Amazon quadrupled,
and no other store on the chart comes close. The biggest climb among them is
Walmart's, and it is a few points against Amazon's forty.

Exact figures are deliberately not repeated here. They move every week and a
hand-typed copy in a README is a copy that goes stale silently, which is the
one thing this project is not allowed to do. The site computes them at build
time; read them there.

## Methodology, and its limits

CPSC records where a product was sold as a single prose sentence per recall, e.g.
`"Online at Amazon.com from August 2024 through April 2026 for about $140."`

So every figure here is **share of recalls whose retailer description names X**.
It is not share of units sold, and it is not market share. The site says so on
its face, not in a footnote.

Verified before publishing:
- The retailer field is populated on 99.4% to 100% of records every year since 2015.
- The conclusion holds under three independent definitions of "sold online"
  (each roughly doubled since 2015, while Amazon quadrupled).
- It is not an artifact of longer retailer descriptions. Descriptions got
  *shorter*, and holding length constant makes the trend steeper, not weaker.
- The yearly line is finished calendar years only. "Now" is always the last 12
  months, so the figures do not reset every January. `scripts/figures.test.ts`
  replays past Januaries as next year to keep it that way.

## Stack

Vite, React 19, TypeScript, Tailwind 4. Zero runtime cost: data is fetched at
build time and shipped as static JSON. No API keys, no server, no LLM calls.

Palette is authored in OKLCH so one perceptual ramp serves both light and dark.

## Commands

```
npm run data     # fetch CPSC and rebuild src/data/recalls.json
npm run dev      # local dev on :5176
npm run build    # data + typecheck + production build
```

The data step asserts the corpus has not shrunk by more than 0.5% against the
last published build, that every year's retailer field is populated, and that
the newest recall is under 28 days old. It exits non-zero otherwise, so a broken
weekly rebuild fails loudly instead of silently shipping stale numbers.

`npm test` then re-counts the published figures against the raw federal feed,
including all five retailer lines on the chart, and the weekly workflow runs it
between building the data and committing it. A build whose numbers stop matching
the source cannot reach the site.

## Source

CPSC Recalls API, `https://www.saferproducts.gov/RestWebServices/Recall?format=json`
US Government public domain.
