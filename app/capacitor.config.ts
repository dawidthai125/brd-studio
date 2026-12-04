import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'pl.brdstudio.app',
  appName: 'BRD Studio',
  webDir: 'dist',
  backgroundColor: '#0A0A0F',
  ios: { contentInset: 'never' },
  plugins: {
    // Aplikacja ma zawsze ciemne tło: jasne ikony paska stanu i nawigacji także przy jasnym motywie systemu.
    SystemBars: { style: 'DARK' },
    SocialLogin: { providers: { google: true, apple: true, facebook: false, twitter: false }, logLevel: 1 },
  },
}

export default config
