import { existsSync, readFileSync } from 'node:fs'
import type { CapacitorConfig } from '@capacitor/cli'

// Personal settings from scripts/ios-setup.sh. With METIC_SERVER_URL the app shows the MeticAI
// server's own pages; without it, it is upstream's stand-alone app.
const local: Record<string, string> = {}
if (existsSync('ios/local.xcconfig')) {
  for (const line of readFileSync('ios/local.xcconfig', 'utf8').split('\n')) {
    const match = line.match(/^(METIC_\w+)\s*=\s*(\S+)/)
    if (match) local[match[1]] = match[2]
  }
}
const appId = local.METIC_APP_ID ?? 'com.metic.app'
const serverUrl = local.METIC_SERVER_URL

const config: CapacitorConfig = {
  appId,
  appName: 'Metic.',
  webDir: serverUrl ? 'ios/shell' : 'dist',
  server: {
    ...(serverUrl ? { url: serverUrl, errorPath: 'offline.html' } : {}),
    androidScheme: 'http',
    // Enable Safari Web Inspector for debugging (Develop → Simulator → Metic)
    webContentsDebuggingEnabled: true,
  },
  ios: {
    // Capacitor defaults the Xcode scheme to "App"; override for our renamed target
    scheme: 'Metic',
    // Match the dark theme background so safe area edges blend seamlessly
    backgroundColor: '#030202',
    allowsLinkPreview: false,
    // Let CSS env(safe-area-inset-*) handle all insets — disable native adjustment
    contentInset: 'never',
    limitsNavigationsToAppBoundDomains: false,
    scrollEnabled: false,
  },
  android: {
    // Match the dark theme background so safe area edges blend seamlessly
    backgroundColor: '#030202',
  },
  plugins: {
    Camera: {
      // iOS camera permissions are declared in Info.plist
    },
    Preferences: {
      // Uses UserDefaults on iOS — no configuration needed
    },
    CapacitorShareTarget: {
      // App Group shared between the main app and the iOS Share Extension.
      // Must match the App Group capability on both targets in Xcode.
      appGroupId: `group.${appId}`,
    },
  },
}

export default config
