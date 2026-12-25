import { fileURLToPath, URL } from 'node:url';
import { copyFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { transform } from 'lightningcss';
import { transformSync as transformJs } from 'esbuild';
import { downgradeCss, downgradeJsEmbeddedCss } from './webosCssDowngrade.ts';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'copy-webos-package',
      closeBundle() {
        const outDir = fileURLToPath(new URL('./dist-webos/', import.meta.url));
        mkdirSync(outDir, { recursive: true });
        const modelsDir = `${outDir}/models`;
        if (existsSync(modelsDir)) rmSync(modelsDir, { recursive: true, force: true });
        for (const name of ['appinfo.json', 'icon.png', 'largeIcon.png']) {
          copyFileSync(fileURLToPath(new URL(`../webos/${name}`, import.meta.url)), `${outDir}/${name}`);
        }
        const assetsDir = `${outDir}/assets`;
        for (const name of readdirSync(assetsDir)) {
          if (name.endsWith('.js')) {
            const filename = `${assetsDir}/${name}`;
            const source = readFileSync(filename, 'utf8');
            const transformed = transformJs(source, {
              target: 'chrome87',
              supported: { 'import-meta': true, 'logical-assignment': false },
              format: 'esm',
              minify: true,
              legalComments: 'none',
            });
            writeFileSync(filename, downgradeJsEmbeddedCss(transformed.code));
          }
          if (!name.endsWith('.css')) continue;
          const filename = `${assetsDir}/${name}`;
          const result = transform({
            filename,
            code: readFileSync(filename),
            targets: { chrome: 87 << 16 },
            minify: true,
          });
          writeFileSync(filename, downgradeCss(result.code.toString()));
        }
      },
    },
  ],
  define: {
    DEV_EXTENSION_ID: JSON.stringify(''),
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    target: 'chrome87',
    outDir: 'dist-webos',
    emptyOutDir: true,
    modulePreload: false,
  },
  optimizeDeps: { exclude: ['essentia.js'] },
  worker: { format: 'es' },
});
