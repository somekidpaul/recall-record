/**
 * The retry wrapper that keeps a transient CPSC blip from paging a human.
 *
 * These run in the same `vitest run` gate as the data tests, so the behaviour
 * the weekly refresh now leans on cannot be quietly removed: if someone drops
 * the retry, "rides through a blip" goes red here before it reaches a person.
 */
import { describe, it, expect, vi } from 'vitest'
import { withRetry, fetchCorpus } from './with-retry.mjs'

describe('withRetry', () => {
  it('returns the first success without retrying', async () => {
    const fn = vi.fn(async () => 'ok')
    const out = await withRetry(fn, { attempts: 4 })
    expect(out).toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('rides through a blip: fails twice, then succeeds on the third attempt', async () => {
    let n = 0
    const fn = vi.fn(async () => {
      n++
      if (n < 3) throw new Error(`blip ${n}`)
      return 'corpus'
    })
    const out = await withRetry(fn, { attempts: 4, delaysMs: [] })
    expect(out).toBe('corpus')
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('exhausts every attempt and rethrows the LAST error unchanged', async () => {
    const fn = vi.fn(async () => {
      throw new Error(`fail ${fn.mock.calls.length}`)
    })
    await expect(withRetry(fn, { attempts: 4, delaysMs: [] })).rejects.toThrow('fail 4')
    expect(fn).toHaveBeenCalledTimes(4)
  })

  it('waits the given backoff between attempts, last value repeating when it runs short', async () => {
    const waited: number[] = []
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, ms?: number) => {
      waited.push(ms ?? 0)
      cb()
      return 0 as unknown as ReturnType<typeof setTimeout>
    }) as typeof setTimeout)
    const fn = vi.fn(async () => {
      throw new Error('always')
    })
    // Two delays, four attempts: three waits, and the third reuses the last
    // value because the list ran out. This is what exercises the clamp.
    await expect(withRetry(fn, { attempts: 4, delaysMs: [10000, 20000] })).rejects.toThrow('always')
    expect(waited).toEqual([10000, 20000, 20000])
    spy.mockRestore()
  })

  it('rejects a non-integer or non-positive attempts', async () => {
    const fn = vi.fn(async () => 'ok')
    await expect(withRetry(fn, { attempts: 0 })).rejects.toThrow('positive integer')
    await expect(withRetry(fn, { attempts: 2.5 })).rejects.toThrow('positive integer')
    await expect(withRetry(fn, { attempts: Infinity })).rejects.toThrow('positive integer')
    expect(fn).not.toHaveBeenCalled()
  })

  it('a single attempt never retries', async () => {
    const fn = vi.fn(async () => {
      throw new Error('once')
    })
    await expect(withRetry(fn, { attempts: 1, delaysMs: [] })).rejects.toThrow('once')
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

/** A Response-shaped stub for fetchCorpus, which only reads .ok and .json(). */
const asResponse = (body: unknown, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => body,
})

describe('fetchCorpus validates the body IS the corpus', () => {
  const corpus = Array.from({ length: 10000 }, (_, i) => ({ RecallDate: '2026-01-01', i }))

  it('returns the array when it is the real corpus', async () => {
    const out = await fetchCorpus('x', { fetchImpl: async () => asResponse(corpus) })
    expect(out).toHaveLength(10000)
  })

  it('throws on a 200 carrying the degraded one-element payload', async () => {
    const degraded = [{ Title: 'Error retrieving Recalls: The underlying provider failed on Open.' }]
    await expect(
      fetchCorpus('x', { fetchImpl: async () => asResponse(degraded) }),
    ).rejects.toThrow('an array of only 1')
  })

  it('throws on a non-200', async () => {
    await expect(
      fetchCorpus('x', { fetchImpl: async () => asResponse(null, false, 503) }),
    ).rejects.toThrow('HTTP 503')
  })

  it('throws, naming the Message, when the body is an object not an array', async () => {
    await expect(
      fetchCorpus('x', { fetchImpl: async () => asResponse({ Message: 'nope' }) }),
    ).rejects.toThrow('Message')
  })

  /* The whole point, end to end: a degraded response followed by a healthy one
     heals inside a single call, which is exactly the 2026-12-18 shape. */
  it('withRetry + fetchCorpus ride through a degraded-then-good sequence', async () => {
    const degraded = [{ Title: 'provider failed' }]
    let call = 0
    const fetchImpl = async () => {
      call++
      return asResponse(call < 3 ? degraded : corpus)
    }
    const out = await withRetry(() => fetchCorpus('x', { fetchImpl }), { attempts: 4, delaysMs: [] })
    expect(out).toHaveLength(10000)
    expect(call).toBe(3)
  })
})
