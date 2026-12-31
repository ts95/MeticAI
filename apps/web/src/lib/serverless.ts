import { isDirectMode, isNativePlatform } from '@/lib/machineMode'
import { isPageFromServer } from '@/lib/pageOrigin'

/** The native app, showing pages loaded from a MeticAI server (server.url in capacitor.config.ts). */
export function isServerHostedNative(): boolean {
  return isNativePlatform() && isPageFromServer()
}

/** No MeticAI server behind the app: it talks to the machine and keeps its data itself. */
export function isServerless(): boolean {
  return isDirectMode() || (isNativePlatform() && !isPageFromServer())
}
