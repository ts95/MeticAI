import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { shotTimeMs } from './shotTime'
import { useLastShot } from '@/hooks/useLastShot'
import { createProxyShotDataService } from '@/services/shots/ProxyShotDataService'

const MS = Date.UTC(2026, 11, 31, 9, 13, 49)

describe('shotTimeMs', () => {
  it.each([
    ['epoch seconds', MS / 1000],
    ['fractional seconds', MS / 1000 + 0.0004],
    ['a numeric string', String(MS / 1000)],
    ['milliseconds', MS],
    ['an ISO date', '2026-12-31T09:13:49Z'],
  ])('reads %s', (_name, value) => {
    expect(Math.round(shotTimeMs(value)! / 1000)).toBe(MS / 1000)
  })

  it.each([null, undefined, '', 0, 'nonsense'])('returns null for %j', (value) => {
    expect(shotTimeMs(value)).toBeNull()
  })
})

describe('useLastShot', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('counts minutes from the server\'s epoch seconds', async () => {
    const body = { profile_name: 'P', date: 'd', filename: 'f', timestamp: Date.now() / 1000 - 90 * 60, final_weight: 1, total_time: 1 }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body))))
    const { result } = renderHook(() => useLastShot(true))
    await waitFor(() => expect(result.current.minutesAgo).toBe(90))
  })
})

describe('the home page greeting', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('gets the last shot in epoch seconds', async () => {
    const body = { profile_name: 'P', date: 'd', filename: 'f', timestamp: MS / 1000, final_weight: 1, total_time: 1 }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ shots: [body] }), { headers: { 'content-type': 'application/json' } })))
    expect((await createProxyShotDataService().getLastShot())?.time).toBe(MS / 1000)
  })
})
