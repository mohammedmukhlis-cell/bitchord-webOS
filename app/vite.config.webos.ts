import { fileURLToPath, URL } from 'node:url';
import { copyFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { transform } from 'lightningcss';
import { transformSync as transformJs } from 'esbuild';

function flattenCssAtLayers(code: string): string {
  let output = code.replace(/@layer\s+[A-Za-z0-9_, -]+;/g, '');
  for (;;) {
    const match = /@layer\s+[A-Za-z0-9_-]+\s*\{/.exec(output);
    if (!match) break;
    const open = match.index + match[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < output.length; i++) {
      if (output[i] === '{') depth++;
      if (output[i] === '}') {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close < 0) break;
    output = output.slice(0, match.index) + output.slice(open + 1, close) + output.slice(close + 1);
  }
  return output;
}

function replaceColorMix(code: string): string {
  let output = code;
  while (output.includes('color-mix(')) {
    const start = output.indexOf('color-mix(');
    let depth = 0;
    let end = -1;
    for (let i = start; i < output.length; i++) {
      if (output[i] === '(') depth++;
      if (output[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    const body = output.slice(start + 'color-mix('.length, end);
    const argumentsList: string[] = [];
    let argumentStart = 0;
    let nested = 0;
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '(') nested++;
      else if (body[i] === ')') nested--;
      else if (body[i] === ',' && nested === 0) {
        argumentsList.push(body.slice(argumentStart, i).trim());
        argumentStart = i + 1;
      }
    }
    argumentsList.push(body.slice(argumentStart).trim());
    const rawOperands = argumentsList.slice(1);
    const transparentPattern = /^transparent(?:\s+[-+]?(?:\d*\.?\d+)%?)?$/i;
    const transparentOperand = rawOperands.find((operand) => transparentPattern.test(operand));
    const colorOperand = rawOperands.find((operand) => !transparentPattern.test(operand));
    let fallback = rawOperands
      .map((operand) => operand.replace(/\s+[-+]?(?:\d*\.?\d+)%$/, '').trim())
      .find((operand) => operand && !/^transparent$/i.test(operand)) ?? 'transparent';
    const color = colorOperand?.replace(/\s+[-+]?(?:\d*\.?\d+)%$/, '').trim();
    if (transparentOperand && colorOperand && color === 'var(--systemPrimary)') {
      const colorPercent = colorOperand.match(/\s+([-+]?(?:\d*\.?\d+))%$/)?.[1];
      const transparentPercent = transparentOperand.match(/\s+([-+]?(?:\d*\.?\d+))%$/)?.[1];
      const colorWeight =
        colorPercent === undefined ? (transparentPercent === undefined ? 50 : 100 - Number(transparentPercent)) : Number(colorPercent);
      const transparentWeight =
        transparentPercent === undefined ? (colorPercent === undefined ? 50 : 100 - Number(colorPercent)) : Number(transparentPercent);
      const totalWeight = colorWeight + transparentWeight;
      const opacity = totalWeight === 0 ? 0 : Math.max(0, Math.min(1, colorWeight / totalWeight));
      fallback = `rgba(255, 255, 255, ${opacity})`;
    }
    output = output.slice(0, start) + fallback + output.slice(end + 1);
  }
  return output;
}

function replaceHasSelectors(code: string): string {
  let output = code;
  while (output.includes(':has(')) {
    const start = output.indexOf(':has(');
    let depth = 0;
    let end = -1;
    for (let i = start; i < output.length; i++) {
      if (output[i] === '(') depth++;
      if (output[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) break;
    output = output.slice(0, start) + ':not(.never)' + output.slice(end + 1);
  }
  return output;
}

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
            writeFileSync(filename, transformed.code);
          }
          if (!name.endsWith('.css')) continue;
          const filename = `${assetsDir}/${name}`;
          const result = transform({
            filename,
            code: readFileSync(filename),
            targets: { chrome: 87 << 16 },
            minify: true,
          });
          const downgraded = replaceHasSelectors(replaceColorMix(flattenCssAtLayers(result.code.toString())));
          writeFileSync(filename, downgraded);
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
