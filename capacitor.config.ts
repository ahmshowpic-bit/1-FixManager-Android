import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.shop.maintenance',
  appName: 'FixManager',
  webDir: 'frontend/dist-android',
  plugins: { SystemBars: { insetsHandling: 'disable', style: 'DARK' } }
};

export default config;
