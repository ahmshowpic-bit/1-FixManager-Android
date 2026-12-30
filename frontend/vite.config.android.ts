import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Android (Capacitor) bundle config.
 * - Swaps the Express router factory for the in-process MiniRouter.
 * - Swaps the axios transport for the in-process bridge transport.
 * - Maps node builtins used by the shared backend code onto WebView shims.
 */
const bridgeSwap: Plugin = {
  name: 'android-bridge-swap',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source.replace(/\\/g, '/').endsWith('core/http/routerFactory')) {
      return r('../backend/src/core/http/routerFactory.mini.ts');
    }
    const imp = (importer ?? '').replace(/\\/g, '/');
    if (source === './transport' && imp.includes('/frontend/src/api/')) {
      return r('./src/api/transport.bridge.ts');
    }
    if (source === '@/lib/saveBlob' || source.endsWith('/lib/saveBlob')) {
      return r('./src/lib/saveBlob.android.ts');
    }
    return null;
  },
};

const moduleReport: Plugin = {
  name: 'android-module-report',
  generateBundle() {
    const ids = [...this.getModuleIds()].map((x) => x.replace(/\\/g, '/'));
    const pick = ids.filter((x) => /backend\/src|bridge\/|transport|better-sqlite3/.test(x) && !/node_modules\/(react|scheduler)/.test(x));
    require('node:fs').writeFileSync(require('node:path').join(require('node:os').tmpdir(), 'android-modules.txt'), ids.join('\n'));
    console.log('[module-report] total modules:', ids.length, ' backend/bridge-related:', pick.length);
  },
};

export default defineConfig({
  plugins: [bridgeSwap, react(), tailwindcss(), moduleReport],
  resolve: {
    alias: {
      '@': r('./src'),
      '@shared': r('../shared'),
      '@bridge': r('./src/bridge'),
      'node:crypto': r('./src/bridge/nodeshim/crypto.ts'),
      'node:fs': r('./src/bridge/nodeshim/fs.ts'),
      'node:path': r('./src/bridge/nodeshim/path.ts'),
      'node:os': r('./src/bridge/nodeshim/os.ts'),
      'node:stream/promises': r('./src/bridge/nodeshim/streamPromises.ts'),
      'node:stream': r('./src/bridge/nodeshim/stream.ts'),
      'better-sqlite3-multiple-ciphers': r('./src/bridge/nodeshim/betterSqlite3.ts'),
    },
  },
  define: { 'import.meta.env.VITE_ANDROID_PERSONAL': JSON.stringify('true') },
  base: './',
  // es2019, not es2022: the bundle runs inside the phone's own System WebView, which is whatever the customer's device has
  // — often years behind. An es2022 bundle throws «SyntaxError: Unexpected token '='» on an older WebView and the app shows a
  // blank white screen with no message at all, which is the worst possible failure. Found on a real API 30 emulator: the app
  // started, the WebView loaded the bundle, and the screen stayed white. es2019 is parsed by every WebView still in service.
  build: { outDir: 'dist-android', sourcemap: false, target: 'es2019' },
});
