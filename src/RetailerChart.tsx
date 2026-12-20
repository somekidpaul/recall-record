import { useEffect, useMemo, useRef, useState } from 'react'
import { first, isNow, now, pointName, points, ratio, tickName, type Point } from './series'
import { useMediaQuery } from './usePrefs'

type Row = Point

const Y_MAX = 90
const years = points.map((d) => d.year)

/**
 * Two coordinate systems, because one cannot serve both.
 *
 * Everything in an SVG is expressed in viewBox units, and the browser scales
 * those units to whatever width the container has. On a 375px phone the
 * desktop viewBox scaled by 0.36, which turned 14px axis labels into 5.1px on
 * screen. Measured, not estimated. No amount of CSS fixes that, because the
 * problem is the ratio between the viewBox and the container.
 *
 * So the phone gets its own viewBox, sized so that one unit is roughly one
 * pixel at phone widths. Declared type sizes then land at close to their real
 * size. The right gutter also collapses, because the end-labels it existed for
 * are replaced below the chart by a legend that can use ordinary HTML type.
 */
const DESKTOP = { W: 900, H: 420, PAD: { top: 28, right: 78, bottom: 46, left: 52 }, gap: 19 }
const MOBILE = { W: 360, H: 340, PAD: { top: 18, right: 14, bottom: 36, left: 38 }, gap: 13 }

type Layout = typeof DESKTOP

function geom(L: Layout) {
  const PLOT_W = L.W - L.PAD.left - L.PAD.right
  const PLOT_H = L.H - L.PAD.top - L.PAD.bottom
  return {
    ...L,
    PLOT_W,
    PLOT_H,
    x: (year: number) => L.PAD.left + ((year - years[0]) / (years.at(-1)! - years[0])) * PLOT_W,
    y: (v: number) => L.PAD.top + PLOT_H - (v / Y_MAX) * PLOT_H,
  }
}

type Geom = ReturnType<typeof geom>

const COMPARATORS = [
  { key: 'walmart', label: 'Walmart', color: 'var(--color-alt-1)' },
  { key: 'target', label: 'Target', color: 'var(--color-alt-2)' },
  { key: 'homeDepot', label: 'Home Depot', color: 'var(--color-alt-3)' },
  { key: 'ebay', label: 'eBay', color: 'var(--color-alt-4)' },
] as const

const path = (pts: Array<[number, number]>) =>
  pts.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ')

/** Rough polyline length, used to seed the scroll-driven draw animation. */
const length = (pts: Array<[number, number]>) =>
  pts.reduce((n, p, i) => (i === 0 ? 0 : n + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1])), 0)

function seriesPoints(G: Geom, pick: (d: Row) => number | null): Array<[number, number]> {
  return points
    .filter((d) => pick(d) != null)
    .map((d) => [G.x(d.year), G.y(pick(d) as number)] as [number, number])
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * Every series' value at one year, sorted high to low so the tooltip reads
 * like a standing. Amazon keeps its own color; comparators keep theirs.
 *
 * When the counterargument line is showing, its value belongs in the readout
 * too. Drawing a line the tooltip refuses to explain would be the exact
 * sleight of hand this piece is arguing against.
 */
function readout(d: Row, soleOnly: boolean, showControl = false) {
  const rows = [
    {
      key: 'amazon',
      // Just "Amazon" in both modes. It used to read "Amazon only" when the
      // toggle was on, which put "Amazon" (inline label) and "Amazon only"
      // (legend) on the same line at the same value, and a first-time reader
      // took that for a chart bug, two lines that happened to share a number.
      // The toggle right above the chart already says which mode is on, so the
      // line is simply the Amazon line and its value follows the toggle.
      label: 'Amazon',
      value: (soleOnly ? d.amazonOnly : d.retailers.amazon) as number,
      color: 'var(--color-signal)',
    },
    ...COMPARATORS.map((c) => ({
      key: c.key as string,
      label: c.label,
      value: d.retailers[c.key] as number,
      color: c.color,
    })),
  ]
  const sorted = rows.filter((r) => r.value != null).sort((a, b) => b.value - a.value)

  // The baseline is not a retailer, so it sits apart rather than in the ranking.
  return showControl && d.online.mid != null
    ? [
        ...sorted,
        {
          key: 'control',
          label: 'Sold online, any',
          value: d.online.mid as number,
          color: 'var(--color-control)',
        },
      ]
    : sorted
}

/** Highest point across all series at this year, so the tooltip clears them all. */
function topOf(G: Geom, d: Row, soleOnly: boolean, showControl: boolean) {
  return Math.min(...readout(d, soleOnly, showControl).map((s) => G.y(s.value)))
}

/*
 * THE COMPARATORS DO NOT GET END-LABELS ANY MORE, and this replaced a function
 * that spent thirty lines fighting the symptom.
 *
 * The comparators all sit in single digits while Amazon runs toward fifty, so
 * all four live inside the bottom twelfth of a chart scaled for Amazon, and their
 * natural label positions were on top of each other. A declutter pass pushed
 * them apart by a minimum gap, which worked in the sense that the labels no
 * longer overlapped and failed in every other sense: measured, Home Depot
 * landed at y=377 against a plot floor of 376, and eBay at y=396 against the
 * year labels at y=404. The type had been shoved out of the chart to make room
 * for itself, and it pointed at the wrong heights on the way out.
 *
 * No amount of nudging fixes four values inside eleven percentage points. So
 * the legend below the chart, which the phone layout already used, is now the
 * only place comparators are named. Amazon keeps an inline label because it is
 * the subject and it sits alone at 60.9%. The gutter that held four labels
 * shrinks from 132 units to 78, and the plot gets the difference.
 */

export default function RetailerChart() {
  const [showControl, setShowControl] = useState(false)
  /**
   * KEPT MOUNTED WHILE IT LEAVES.
   *
   * The path was rendered as `showControl && <path/>`, so turning the objection
   * off unmounted it in the same frame and the line vanished. An element cannot
   * animate out if React has already removed it. This latch stays true through
   * the exit so there is something on screen to animate, then clears.
   *
   * 520ms in, 420ms out, and the timeout matches the shorter exit. Leaving is
   * allowed to be quicker than arriving: the reader already knows what the mark
   * was, so the exit only has to show which line went away.
   */
  const [controlMounted, setControlMounted] = useState(false)

  useEffect(() => {
    if (showControl) {
      setControlMounted(true)
      return
    }
    if (!controlMounted) return
    const t = setTimeout(() => setControlMounted(false), 420)
    return () => clearTimeout(t)
  }, [showControl, controlMounted])
  /**
   * OPENS ON THE MEASURE THE HEADLINE USES. It defaulted to false, and that was
   * a real defect rather than a preference.
   *
   * The headline is amazonOnly: "Nearly half of every product recall in America
   * is something you could only buy on Amazon", printed at 48.3%. The chart then
   * opened on the OTHER measure and drew a line ending at 60.9%. A reader took
   * in one number in the largest type on the page, scrolled, and met a different
   * number 11.3 points away with nothing connecting them, under a control whose
   * labels only make sense once you already understand the distinction.
   *
   * No wording fixes that. The chart was answering a question the page had not
   * asked. Opening on soleOnly means the line lands on the headline figure, and
   * the toggle stops being a puzzle and becomes what it was always for: count it
   * the looser way and the trend is still there, in fact it is higher.
   */
  const [soleOnly, setSoleOnly] = useState(true)
  const [hover, setHover] = useState<Row | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  /**
   * Arrow keys walk the series, Home and End jump to the ends, Escape clears.
   * A chart you can only read with a mouse is a chart half the point of this
   * piece is arguing against.
   */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = hover ? points.indexOf(hover) : -1
    const go = (n: number) => {
      e.preventDefault()
      setHover(points[clamp(n, 0, points.length - 1)])
    }
    if (e.key === 'ArrowRight') go(i < 0 ? 0 : i + 1)
    else if (e.key === 'ArrowLeft') go(i < 0 ? points.length - 1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(points.length - 1)
    else if (e.key === 'Escape') setHover(null)
  }


  /* The phone gets a different coordinate system, not a scaled-down one. */
  const isMobile = useMediaQuery('(max-width: 640px)')
  const G = useMemo(() => geom(isMobile ? MOBILE : DESKTOP), [isMobile])
  const { W, H, PAD, PLOT_W, PLOT_H, x, y } = G

  const amazon = useMemo(
    () => seriesPoints(G, (d) => (soleOnly ? d.amazonOnly : d.retailers.amazon)),
    [soleOnly, G],
  )
  const control = useMemo(() => seriesPoints(G, (d) => d.online.mid), [G])
  const comparators = useMemo(
    () => COMPARATORS.map((c) => ({ ...c, pts: seriesPoints(G, (d) => d.retailers[c.key]) })),
    [G],
  )

  /**
   * The year under a pointer, from anywhere in the plot.
   *
   * Each year used to have its own invisible strip, sized for one year more than
   * there are gaps between, which left a dead sliver at every boundary where the
   * readout blinked off. On a phone a strip was 12px wide. Nearest point has no
   * boundaries, so a finger can slide along the line.
   */
  const pointAt = (clientX: number) => {
    const box = svgRef.current!.getBoundingClientRect()
    const across = ((clientX - box.left) / box.width) * W - PAD.left
    return points[clamp(Math.round((across / PLOT_W) * (points.length - 1)), 0, points.length - 1)]
  }

  /* A tap leaves the readout open, so a tap anywhere else has to close it. iOS
     does not blur the chart for a tap on plain text. */
  useEffect(() => {
    if (!hover) return
    const close = (e: PointerEvent) => {
      if (!svgRef.current?.contains(e.target as Node)) setHover(null)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [hover])

  const amzLast = soleOnly ? now.amazonOnly! : now.retailers.amazon!
  /* THE COMPARATOR CLAIM IS DERIVED NOW, BECAUSE THE ASSERTED ONE HAD GONE
     FALSE.
     The payoff line under the objection toggle used to end "and Walmart, Target
     and Home Depot are flat or falling over the same stretch". That was typed
     once and never recomputed, and the data had moved out from under it:
     Walmart climbs from 6.9% in 2015 and peaks at 17.7% in 2024, so it is
     neither flat nor falling. Worse, App.tsx already tells the reader
     "Walmart rises, then drops", which is correct, so the page contradicted
     itself about a line the reader can watch climbing two inches above the
     sentence.
     Naming the biggest climber out of the series instead means the claim cannot
     rot again: if Target ever overtakes Walmart the sentence renames itself,
     and the figures move with the weekly refresh like every other number here.
     Both ends are shares of ALL recalls, which is what the comparator lines on
     this chart are, so the comparison stays inside one measure. */
  const climb = COMPARATORS.map((c) => ({
    label: c.label,
    from: ratio.retailers[c.key]!,
    to: now.retailers[c.key]!,
  })).sort((a, b) => b.to - b.from - (a.to - a.from))[0]

  return (
    <figure className="m-0">
      <div className="mb-6 flex flex-col items-start gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        {/* TWO DIFFERENT KINDS OF CONTROL, drawn differently on purpose.
            They used to look identical, and that was the confusion: one ADDS a
            line to the chart, the other CHANGES what the orange line counts.
            Wearing the same pill, "Amazon only" read as "show only the Amazon
            series", a filter over what is drawn, when it actually reopens the
            question of what is being measured.

            So the objection stays a switch, because it adds a mark. The Amazon
            measure becomes a two-state choice with both options visible at
            once, which is the same sliding pill the theme control uses, and it
            cannot be mistaken for a filter because there is nothing to turn
            off. */}
        <Toggle
          on={showControl}
          onClick={() => setShowControl((v) => !v)}
          tone="var(--color-control)"
          swatch="dashed"
          detail="shows how much of the rise online shopping explains"
        >
          The obvious objection
        </Toggle>

        <div className="flex items-center gap-3">
          <div
            role="group"
            aria-label="How the orange Amazon line is counted"
            className="relative grid grid-cols-2 rounded-full border border-[var(--color-rule)] p-[3px]"
          >
            <span
              aria-hidden
              className="pill absolute inset-y-0.5 left-0.5 rounded-full bg-[var(--color-signal)]"
              style={{ width: 'calc((100% - 0.25rem) / 2)', transform: `translateX(${soleOnly ? 100 : 0}%)` }}
            />
            {/* TWO WORDS THAT ARE ACTUALLY DIFFERENT.

                These read "Amazon named" and "Only Amazon named". Both contain
                "Amazon named", so the eye reads the same phrase twice and the
                whole distinction rides on one small word "Only" that is easy to
                miss. Tested on a real reader (the person this is built for) it
                failed three or four times.

                Now "Amazon included" and "Amazon only": parallel, both lead with
                Amazon, and the trailing word carries the entire meaning.
                "included" says it can sit next to other stores, "only" says it
                cannot. That is the actual axis.

                Not "Sold": the method note is explicit that CPSC's retailer
                sentence records who gets NAMED, not who sold what, so the label
                must not quietly make the stronger claim the page refuses to. */}
            {[
              { sole: false, label: 'Amazon included', full: 'Count every recall that names Amazon at all, even if it names other stores too' },
              { sole: true, label: 'Amazon only', full: 'Count only the recalls where Amazon is the one and only big-name store named' },
            ].map((o) => (
              <button
                key={o.label}
                type="button"
                onClick={() => setSoleOnly(o.sole)}
                aria-pressed={o.sole === soleOnly}
                className={`relative z-10 rounded-full px-4 py-2 text-[14px] whitespace-nowrap transition-colors duration-150 ${
                  o.sole === soleOnly
                    ? 'text-[var(--color-paper)]'
                    : 'text-[var(--color-ink-soft)] hover:text-[var(--color-ink)]'
                }`}
              >
                {o.label}
                <span className="sr-only">. {o.full}</span>
              </button>
            ))}
          </div>
        </div>

        {/* One line, and it earns its place by being the thing the labels
            cannot say on their own. The whole control rests on a fact about
            the source that a reader has no way to know: a single notice can
            list several stores. Without that, "only" has nothing to be the
            opposite of, and the two states look like the same number twice.
            Stated once, here, next to the switch it explains. */}
        {/* WHAT IT MEANS, THEN WHY YOU WOULD TOUCH IT.

            This said only the first half. A reader who understood the
            definition perfectly still had no reason to press anything, so the
            control read as a puzzle to be solved rather than a thing to use.
            The second sentence gives it a purpose, and the purpose is the point
            of the control existing: the finding does not depend on which of the
            two definitions you prefer. */}
        <p className="m-0 mt-9 basis-full measure text-[15px] leading-[1.5] text-[var(--color-ink-faint)]">
          A single recall can name more than one store. <em>Amazon included</em> counts every
          recall that mentions Amazon at all. <em>Amazon only</em> counts just the ones where it is
          the only big-name store. Either way, the climb is there.
        </p>
      </div>

      <div className="relative">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto overflow-visible"
          /* Here and not on the rect. Chrome ignores it on a shape inside the svg
             and takes the drag away after two points. */
          style={{ touchAction: 'pan-y pinch-zoom' }}
          role="application"
          tabIndex={0}
          onKeyDown={onKeyDown}
          onBlur={() => setHover(null)}
          aria-label={`Share of US consumer product recalls naming each store, ${first.year} to now. Amazon goes from ${soleOnly ? first.amazonOnly : first.retailers.amazon} percent in ${first.year} to ${amzLast} percent over the last 12 months. Use arrow keys to read each year. Full figures are in the table below.`}
        >
          {[0, 25, 50, 75].map((v) => (
            <g key={v}>
              <line
                x1={PAD.left} x2={PAD.left + PLOT_W} y1={y(v)} y2={y(v)}
                stroke="var(--color-rule)" strokeWidth={1}
              />
              <text
                x={PAD.left - (isMobile ? 7 : 10)} y={y(v)} dy="0.32em" textAnchor="end"
                className={`fill-[var(--color-ink-faint)] tabular-nums ${isMobile ? 'text-[13px]' : 'text-[15px]'}`}
              >
                {v}%
              </text>
            </g>
          ))}

          {/* Every year is labelled on desktop. With only twelve points the
              gaps read as missing data rather than as breathing room, and the
              reader should be able to see the granularity they are actually
              looking at.

              On a phone there is not room for twelve, so it drops to every
              other year. The latest year always survives the thinning, because
              it is the one the whole piece is about. */}
          {points.map((d, i) => {
            const isLast = isNow(d)
            /* Counted back from the newest year, so the latest label always
               survives and the thinning stays stable as years are added.
               Every 2nd year on desktop, every 4th on a phone: 23 years across
               770 units leaves 35 units per label against type that is 24 wide,
               which is a collision, not a tight fit. */
            const step = isMobile ? 4 : 2
            if (!isLast && (points.length - 1 - i) % step !== 0) return null
            return (
              <text
                key={d.year} x={x(d.year)} y={H - (isMobile ? 12 : 16)} textAnchor="middle"
                className={`tabular-nums ${isMobile ? 'text-[13px]' : 'text-[14px]'} ${
                  isLast
                    ? 'fill-[var(--color-ink-soft)] font-semibold'
                    : 'fill-[var(--color-ink-faint)]'
                }`}
              >
                {tickName(d)}
              </text>
            )
          })}

          {/* Comparators first, so the subject sits on top of its context. */}
          {comparators.map((c) => (
            <path
              key={c.key} d={path(c.pts)} fill="none" stroke={c.color}
              strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
              className="draw-in" style={{ '--len': length(c.pts) } as React.CSSProperties}
            />
          ))}

          {/*
            The counterargument. Dashed, neutral, deliberately unglamorous.

            IT DRAWS ITSELF IN, and that is comprehension rather than decoration.
            It used to appear instantly and fully formed, so a reader who pressed
            the button got a new line already lying across the chart with no
            sense of where it came from or which of the marks was the new one.
            Drawing it left to right over half a second answers both: the eye
            follows the thing that moves, and the shape of the comparison is
            legible as it happens.

            This is FUNCTIONAL motion by the rule the rest of the file follows.
            It answers a press, it never starts on its own, and it is the direct
            result of something the reader just did, so it runs regardless of the
            motion preference. The `key` restarts the animation on every toggle
            rather than only the first.
          */}
          {controlMounted && (
            <path
              key={`control-${soleOnly}`}
              className={showControl ? 'control-draw' : 'control-erase'}
              d={path(control)} fill="none" stroke="var(--color-control)"
              strokeWidth={2} strokeDasharray="7 5" strokeLinecap="round"
            />
          )}

          {/* The last point is a 12 month window that moves every week, so the
              stretch leading to it is dashed. The reader can see which part of
              the line is provisional without reading a footnote. */}
          <path
            d={path(amazon.slice(0, -1))} fill="none" stroke="var(--color-signal)"
            strokeWidth={3.25} strokeLinecap="round" strokeLinejoin="round"
            className="draw-in" style={{ '--len': length(amazon.slice(0, -1)) } as React.CSSProperties}
          />
          <path
            d={path(amazon.slice(-2))} fill="none" stroke="var(--color-signal)"
            strokeWidth={3.25} strokeLinecap="round" strokeDasharray="6 5"
            className="tail-after"
          />

          {/* The end-labels are the payoff, so they arrive after the line has
              finished drawing rather than sitting there from the start. */}
          {/* The subject keeps its inline label, because it sits alone at the
              top of the chart with nothing to collide with. The growth
              multiplier that used to sit under it is gone: it is anchored to
              2015 while the chart starts in 2004, and a gutter 78 units wide is
              not the place to explain that. The methodology section is. */}
          {!isMobile && (
            <>
              <text
                x={x(now.year) + 10} y={y(amzLast) - 9} dy="0.32em"
                className="label-after fill-[var(--color-signal)] text-[16px] font-semibold"
              >
                Amazon
              </text>
              <text
                x={x(now.year) + 10} y={y(amzLast) + 10} dy="0.32em"
                className="label-after fill-[var(--color-signal)] text-[15px] font-semibold tabular-nums"
              >
                {amzLast}%
              </text>
            </>
          )}

          {/* Crosshair. Appears at the hovered year, behind the dots. */}
          {hover && (
            <line
              x1={x(hover.year)} x2={x(hover.year)} y1={PAD.top} y2={PAD.top + PLOT_H}
              stroke="var(--color-ink-faint)" strokeWidth={1} strokeDasharray="3 3"
            />
          )}

          {/* Every series gets a dot at the hovered year, not just the subject.
              A dot on one line only implied the others were not measured. */}
          {hover &&
            readout(hover, soleOnly, showControl).map((s) => (
              <circle
                key={s.key} cx={x(hover.year)} cy={y(s.value)} r={s.key === 'amazon' ? 5 : 4}
                fill={s.color} stroke="var(--color-paper)" strokeWidth={1.5}
              />
            ))}

          {/* Resting state: a single dot marks the latest Amazon value. */}
          {!hover && (
            <circle
              cx={x(now.year)} cy={y(amzLast)} r={4} fill="var(--color-signal)"
              className="tail-after"
            />
          )}

          {/* One surface over the whole plot. A vertical swipe belongs to the page,
              which cancels the pointer, and that closes the readout so it is not
              left covering the chart. */}
          <rect
            data-plot x={PAD.left - 10} y={PAD.top} width={PLOT_W + 20} height={PLOT_H}
            fill="transparent"
            onPointerDown={(e) => setHover(pointAt(e.clientX))}
            onPointerMove={(e) => setHover(pointAt(e.clientX))}
            onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null) }}
            onPointerCancel={() => setHover(null)}
          />
        </svg>

        {hover && (
          <div
            data-readout
            className="pointer-events-none absolute z-10 w-[var(--tip)] -translate-y-full rounded-xl border border-[var(--color-rule)] bg-[var(--color-paper)] px-4 py-3.5 shadow-2xl [--tip:min(17rem,100%)] sm:px-5 sm:py-4 sm:[--tip:min(26rem,100%)]"
            style={{
              /* Positioned from the viewBox in percentages, so it tracks the
                 point at every container width without a resize listener.

                 THE BOX IS KEPT INSIDE THE CHART, where it used to be the box's
                 middle. The width was whatever the longest line needed, 398px
                 on a 375px phone, and the clamp held its centre between 12 and
                 88 percent. Tapping the newest point put every percentage off
                 the right of the screen. */
              left: `clamp(0px, calc(${(x(hover.year) / W) * 100}% - var(--tip) / 2), calc(100% - var(--tip)))`,
              top: `${(topOf(G, hover, soleOnly, showControl) / H) * 100}%`,
              marginTop: '-14px',
            }}
          >
            <div className="flex items-baseline justify-between gap-3 border-b border-[var(--color-rule)] pb-3">
              <span className="font-[family-name:var(--font-display)] text-[20px] leading-none tracking-tight whitespace-nowrap text-[var(--color-ink)] tabular-nums sm:text-[24px]">
                {pointName(hover)}
              </span>
              <span className="font-[family-name:var(--font-mono)] text-[11px] uppercase tracking-wider whitespace-nowrap text-[var(--color-ink-faint)] tabular-nums sm:text-[13px]">
                {hover.recalls} recalls
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-1.5 sm:mt-3.5 sm:gap-y-2.5">
              {readout(hover, soleOnly, showControl).map((s) => (
                <div key={s.key} className="contents">
                  <dt
                    className={`flex items-center gap-2.5 ${
                      s.key === 'amazon'
                        ? 'text-[17px] font-semibold'
                        : 'text-[16px] text-[var(--color-ink-soft)]'
                    }`}
                    style={s.key === 'amazon' ? { color: s.color } : undefined}
                  >
                    <span
                      aria-hidden
                      className="inline-block shrink-0 rounded-full"
                      style={{
                        background: s.color,
                        width: s.key === 'amazon' ? 11 : 9,
                        height: s.key === 'amazon' ? 11 : 9,
                      }}
                    />
                    {s.label}
                  </dt>
                  <dd
                    className={`m-0 text-right tabular-nums ${
                      s.key === 'amazon'
                        ? 'text-[19px] font-semibold'
                        : 'text-[17px] text-[var(--color-ink-soft)]'
                    }`}
                    style={s.key === 'amazon' ? { color: s.color } : undefined}
                  >
                    {s.value}%
                  </dd>
                </div>
              ))}
            </dl>
            {soleOnly && (
              <p className="m-0 mt-3.5 border-t border-[var(--color-rule)] pt-3 text-[14px] leading-snug text-[var(--color-ink-faint)]">
                <span className="tabular-nums">{hover.amazonOnlyCount}</span> of{' '}
                <span className="tabular-nums">{hover.recalls}</span> name Amazon and no other big-name store
              </p>
            )}
          </div>
        )}
      </div>

      {/* The only place the comparators are named, on every viewport.
          HTML type at a real size, rather than SVG type competing for eleven
          percentage points of vertical room. Values are the last 12 months. */}
      {/* The number sits next to its name, not at the far edge of a cell.
          `ml-auto` pushed every value to the right of a fixed-width column, so
          the gap between a label and its own figure was set by the length of
          the label: measured at 39px after "Home Depot" and 88px after "eBay".
          A legend read that way looks like five unrelated pairs. */}
      {(
        <ul className="m-0 mt-6 flex list-none flex-wrap gap-x-7 gap-y-3 p-0 sm:mt-7">
          {readout(now, soleOnly, showControl).map((s) => (
            <li key={s.key} className="flex items-baseline gap-2 text-[14px] leading-snug">
              <span
                aria-hidden
                className="mt-[1px] inline-block size-2.5 shrink-0 rounded-full"
                style={{ background: s.color }}
              />
              <span className="text-[var(--color-ink-soft)]">{s.label}</span>
              <span className="font-semibold tabular-nums text-[var(--color-ink)]">
                {s.value}%
              </span>
            </li>
          ))}
        </ul>
      )}

      {/* Announced to screen readers as the keyboard selection moves. */}
      <p className="sr-only" role="status" aria-live="polite">
        {hover
          ? `${pointName(hover)}: ${readout(hover, soleOnly, showControl)
              .map((s) => `${s.label} ${s.value} percent`)
              .join(', ')}`
          : ''}
      </p>

      {/* The same figures as a real table. A chart is a rendering of data, not
          a replacement for it, so the data itself stays reachable.

          The .sr-only sits on a WRAPPER, not on the table. On the table it did
          not work: a table under the default auto layout takes the larger of
          its specified width and its minimum content width, so width:1px left
          it 632px wide. clip-path hid it, but it still stretched the document
          to 655px against a 375px phone, and the page zoomed out to fit. That
          was the whole mobile bug. A block wrapper does honour width:1px, and
          overflow:hidden clips the table inside it, so the table keeps its
          native display and its semantics for a screen reader. */}
      <div className="sr-only">
      <table>
        <caption>
          Share of US consumer product recalls naming each store, by year
        </caption>
        <thead>
          <tr>
            <th scope="col">Year</th>
            <th scope="col">Recalls</th>
            <th scope="col">Amazon</th>
            <th scope="col">Amazon only</th>
            {COMPARATORS.map((c) => (
              <th key={c.key} scope="col">{c.label}</th>
            ))}
            <th scope="col">Sold online, any</th>
          </tr>
        </thead>
        <tbody>
          {points.map((d) => (
            <tr key={d.year}>
              <th scope="row">{pointName(d)}</th>
              <td>{d.recalls}</td>
              <td>{d.retailers.amazon}%</td>
              <td>{d.amazonOnly}%</td>
              {COMPARATORS.map((c) => (
                <td key={c.key}>{d.retailers[c.key]}%</td>
              ))}
              <td>{d.online.mid}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <figcaption className="mt-8 measure text-[17px] leading-[1.6] text-[var(--color-ink-soft)]">
        <p className="m-0">
          The share of US consumer product recalls that mention each company. CPSC writes down where a
          product was sold as one sentence, so this counts <em>mentions</em>, not sales or
          market share. A few of the Amazon-only recalls also name a small shop or the brand&rsquo;s
          own website. Take those out and it is still {now.soleCleanShare}% of every recall in the
          last 12 months, {now.soleClean} of {now.recalls}.
        </p>
        <p className="mt-3 mb-0">
          {showControl ? (
            <strong className="font-semibold text-[var(--color-ink)]">
              Among recalls sold online at all, the share naming Amazon went from{' '}
              {ratio.amazonOfOnline}% in {ratio.year} to {now.amazonOfOnline}% over the last 12 months.
              Online shopping growing cannot
              explain a share measured inside online shopping. Over the same stretch the biggest
              climb by any other store on this chart is {climb.label}, from {climb.from}% to{' '}
              {climb.to}%.
            </strong>
          ) : (
            <strong className="font-semibold text-[var(--color-ink)]">The obvious objection is that everyone shops online now. Flip the &ldquo;obvious objection&rdquo; toggle above the chart to see whether it holds.</strong>
          )}
        </p>
      </figcaption>
    </figure>
  )
}

/**
 * A toggle wears the colour of the thing it controls.
 *
 * Both of these used to light up in the signal orange. That was wrong for the
 * objection toggle, which adds the muted "sold online" line: you pressed an
 * orange button and a tan dashed line appeared, so nothing on screen told you
 * which mark you had just summoned. The sole-retailer toggle keeps the orange,
 * because the line it changes genuinely is the orange one.
 *
 * The swatch carries the same dash pattern as the line it draws, so the link
 * survives for anyone who cannot separate the two hues.
 */
function Toggle({
  on,
  onClick,
  tone = 'var(--color-signal)',
  swatch,
  detail,
  children,
}: {
  on: boolean
  onClick: () => void
  tone?: string
  swatch?: 'solid' | 'dashed'
  /** Read out after the visible label, never instead of it, so a person using
      voice control can say the words they see. */
  detail?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`flex items-center gap-2.5 rounded-full border px-5 py-2.5 text-[15px] transition-colors ${
        on
          ? ''
          : 'border-[var(--color-rule)] text-[var(--color-ink-soft)] hover:border-[var(--color-ink-faint)] hover:text-[var(--color-ink)]'
      }`}
      style={
        on ? { borderColor: tone, background: tone, color: 'var(--color-paper)' } : undefined
      }
    >
      {swatch && (
        <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden className="shrink-0 overflow-visible">
          <line
            x1="0" y1="4" x2="18" y2="4"
            stroke={on ? 'var(--color-paper)' : tone}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={swatch === 'dashed' ? '5 4' : undefined}
          />
        </svg>
      )}
      {children}
      {detail && <span className="sr-only">, {detail}</span>}
    </button>
  )
}
