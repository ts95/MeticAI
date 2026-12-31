/**
 * Whether the page came over the network. Capacitor serves the app's own bundle from
 * capacitor://localhost (iOS) or http://localhost (Android).
 */
export function isPageFromServer(): boolean {
  if (typeof window === 'undefined') return false
  const { protocol, hostname } = window.location
  return /^https?:$/.test(protocol) && hostname !== 'localhost'
}
