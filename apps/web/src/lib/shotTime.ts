/**
 * A shot's time in epoch milliseconds, or null. The server passes on the machine's epoch
 * seconds (as a number or numeric string); older servers sent ISO dates.
 */
export function shotTimeMs(timestamp: string | number | null | undefined): number | null {
  if (timestamp === null || timestamp === undefined || timestamp === '') return null
  const n = Number(timestamp)
  const ms = Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : new Date(timestamp).getTime()
  return Number.isFinite(ms) && ms > 0 ? ms : null
}
