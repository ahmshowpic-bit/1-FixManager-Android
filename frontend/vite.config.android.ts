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
  // es2020, and the number matters more than it looks. es2019 was chosen to keep an old WebView from choking on modern
  // syntax, and it did something worse: ES2019 has no dynamic import, so the bundler INLINES every lazily-imported chunk
  // into one 2.79 MB entry that the WebView must parse and run before the first paint. The 1.0.150 build (no target set)
  // emitted 19 chunks with modulepreloads and loaded the backend lazily; every build after the es2019 change emitted one
  // file — and those are exactly the builds that hang on the owner's phone at the splash while 1.0.150 opens.
  // es2020 is the level that has dynamic import AND is parsed by WebView 83 (Chrome 83), the oldest thing still in service.
  build: { outDir: 'dist-android', sourcemap: false, target: 'es2020' },
});
