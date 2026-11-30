import type { CapacitorConfig } from '@capacitor/cli';

/**
 * SMFTA AI Pro — Capacitor wrapper (WebView around the LIVE site).
 *
 * Honest architecture: this is a TanStack Start + Nitro server app, so the
 * phone cannot run the server. The APK's WebView loads the live deployment
 * at https://codebase-revival-seven.vercel.app and the API stays on Vercel.
 * The APK therefore needs internet to work — it is NOT a native rewrite and
 * NOT an offline app. See README_APK_BN.md.
 */
const config: CapacitorConfig = {
  appId: 'com.smfta.aipro',
  appName: 'SMFTA AI Pro',
  webDir: '.output/public',
  server: {
    url: 'https://codebase-revival-seven.vercel.app',
    cleartext: false,
    allowNavigation: ['codebase-revival-seven.vercel.app'],
  },
};

export default config;
