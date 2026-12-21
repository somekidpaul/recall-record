/* Types for what the page's tests import from the build. The build itself is
   plain JavaScript; this only lets TypeScript check the tests that use it. */
export function cleanUrl(raw: string | null | undefined): string
export function recallDay(r: { RecallDate?: string } | null | undefined, asOf: string): string | null
export function parseUnits(s: unknown): number | null
