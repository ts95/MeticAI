import { STORAGE_KEYS } from '@/lib/constants'
import { getDefaultMachineUrl } from '@/lib/machineMode'
import { isServerHostedNative } from '@/lib/serverless'
import { capacitorStorage } from '@/services/storage/CapacitorStorage'

export const MACHINE_URL_CHANGED = 'machine-url-changed'

function isNativeRuntime(): boolean {
  if (typeof window === 'undefined') return false
  const cap = (window as unknown as Record<string, unknown>).Capacitor as
    | { isNativePlatform?: () => boolean }
    | undefined
  return !!cap?.isNativePlatform?.()
}

export function getMachineUrlFallback(): string {
  if (typeof window !== 'undefined' && window.location.port === '8080') {
    return `${window.location.protocol}//${window.location.hostname}:8080`
  }
  return 'http://meticulous.local:8080'
}

export async function getStoredMachineUrl(): Promise<string | null> {
  return capacitorStorage.get(STORAGE_KEYS.MACHINE_URL)
}

/**
 * The machine's own address, as the server knows it. Widgets and Live Activities talk to the
 * machine directly, so in a server-hosted native app they work only on the machine's network.
 */
async function machineUrlFromServer(): Promise<string | null> {
  try {
    const response = await fetch('/api/settings')
    const { meticulousIp } = (await response.json()) as { meticulousIp?: string }
    if (!meticulousIp) return null
    const url = `http://${meticulousIp}:8080`
    const { resolveReachableMachineUrl } = await import('@/services/machine/discovery')
    return (await resolveReachableMachineUrl(url)) ?? url
  } catch {
    return null
  }
}

export async function resolveMachineUrl(): Promise<string> {
  if (isServerHostedNative()) {
    const url = await machineUrlFromServer()
    if (url) return url
  }

  const envUrl = import.meta.env.VITE_DEFAULT_MACHINE_URL
  if (envUrl) return envUrl

  const stored = await getStoredMachineUrl()
  if (stored) return stored

  if (isNativeRuntime()) {
    // On native, also check localStorage — setMachineUrl() writes here
    // synchronously during onboarding, before the async Capacitor
    // Preferences write completes.
    if (typeof window !== 'undefined') {
      try {
        const lsUrl = localStorage.getItem(STORAGE_KEYS.MACHINE_URL)
        if (lsUrl) return lsUrl
      } catch { /* localStorage unavailable */ }
    }
    return getMachineUrlFallback()
  }

  return getDefaultMachineUrl()
}

export async function persistMachineUrl(url: string): Promise<void> {
  await capacitorStorage.set(STORAGE_KEYS.MACHINE_URL, url)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(MACHINE_URL_CHANGED))
  }
}
