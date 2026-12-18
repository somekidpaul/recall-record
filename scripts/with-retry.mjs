/**
 * Ride through a transient upstream blip instead of paging a human for it.
 *
 * The weekly refresh has now been emailed as a red failure three times for
 * something that was never broken: the 2026-08-28/29 CPSC outage, a GitHub
 * push 500 on 2026-11-02, and on 2026-12-18 the CPSC API answering the
 * scheduled run with HTTP 200 and a one-element error payload where the ~10,000
 * recall corpus belongs. Every time the pipeline did the right thing (it failed
 * closed and kept serving the last good data) and every time the next run
 * succeeded on its own. The defect was never the data, it was that a blip
 * lasting seconds surfaced as a failure a person had to read and dismiss.
 *
 * So the fetch gets a few attempts with backoff. A blip that clears within a
 * couple of minutes now heals inside the same run. A genuinely long outage
 * still exhausts the attempts, still fails closed, and still catches up on the
 * next scheduled run, which is the correct outcome and is left unchanged.
 */

/** Pause, as a promise. Zero or negative waits resolve on the next tick. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

/**
 * Call `fn` until it returns, up to `attempts` times, waiting `delaysMs[i]`
 * before the (i+1)th retry. Returns the first success. If every attempt throws,
 * rethrows the LAST error unchanged, so the caller's fail-closed path and its
 * error message are exactly what they were before the retry wrapped them.
 *
 * `delaysMs` is indexed by the retry about to happen; when it runs out the last
 * value repeats, so [15000,30000,60000] with attempts:4 waits 15s, 30s, 60s.
 * An empty list means retry with no wait, which is what the tests use.
 */
export async function withRetry(fn, { attempts = 4, delaysMs = [], onRetry } = {}) {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error(`withRetry needs a positive integer attempts, got ${attempts}`)
  }
  let lastError
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(i)
    } catch (error) {
      lastError = error
      const isLast = i === attempts - 1
      if (isLast) break
      if (onRetry) onRetry(error, i + 1, attempts)
      const wait = delaysMs.length ? delaysMs[Math.min(i, delaysMs.length - 1)] : 0
      await sleep(wait)
    }
  }
  throw lastError
}

/**
 * Fetch the CPSC recall corpus once and prove it IS the corpus before trusting
 * it. Throws on a non-200, and on a 200 whose body is not an array of at least
 * `minLength` records, which is the shape the API returns while it is degraded.
 * Both throws are retryable blips to `withRetry`; the messages are the same ones
 * loadRaw raised before this was extracted, so the outage log reads identically.
 *
 * `fetchImpl` is injectable so the behaviour can be tested without the network;
 * production passes nothing and gets the global fetch.
 */
export async function fetchCorpus(apiUrl, { fetchImpl = fetch, minLength = 9000 } = {}) {
  const res = await fetchImpl(apiUrl)
  if (!res.ok) throw new Error(`CPSC API returned HTTP ${res.status}`)
  const json = await res.json()
  if (!Array.isArray(json) || json.length < minLength) {
    throw new Error(
      `CPSC API returned HTTP 200 but not the recall corpus: ` +
        (Array.isArray(json)
          ? `an array of only ${json.length}`
          : `a ${typeof json}${json && json.Message ? ` (Message: ${JSON.stringify(json.Message).slice(0, 120)})` : ''}`),
    )
  }
  return json
}
