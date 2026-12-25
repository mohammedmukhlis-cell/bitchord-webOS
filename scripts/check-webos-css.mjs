import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const assetsDir = new URL('../app/dist-webos/assets/', import.meta.url);
const forbidden = [
  [':has(', 'leftover :has()'],
  [':is(', 'leftover :is()'],
  [':where(', 'leftover :where()'],
  ['color-mix(', 'leftover color-mix()'],
  ['100dvh', 'leftover 100dvh'],
  ['overflow:clip', 'leftover overflow:clip'],
  ['overflow-x:clip', 'leftover overflow-x:clip'],
  ['@container', 'leftover @container'],
];

let failed = false;
for (const name of readdirSync(assetsDir)) {
  if (!name.endsWith('.css') && !name.endsWith('.js')) continue;
  const text = readFileSync(new URL(name, assetsDir), 'utf8');
  for (const [token, label] of forbidden) {
    if (text.includes(token)) {
      console.error(`${name}: ${label}`);
      failed = true;
    }
  }
  if (/(?<!-webkit-)mask-image\s*:/.test(text)) {
    console.error(`${name}: unprefixed mask-image`);
    failed = true;
  }
  if (/\bin oklab\b|\boklab\(|\bin oklch\b|\boklch\(|\bin srgb\b/.test(text)) {
    console.error(`${name}: leftover color interpolation syntax`);
    failed = true;
  }
  if (name.endsWith('.css') && /contain-intrinsic-size\s*:\s*auto\b/.test(text)) {
    console.error(`${name}: leftover contain-intrinsic-size auto`);
    failed = true;
  }
  if (name.endsWith('.css') && /(?:^|[;{])\s*(?:translate|scale)\s*:/.test(text)) {
    console.error(`${name}: leftover individual transform`);
    failed = true;
  }
  if (name.endsWith('.css') && /linear\(/.test(text)) {
    console.error(`${name}: leftover linear() easing`);
    failed = true;
  }
}

if (failed) process.exit(1);
console.log('webOS build assets passed Chromium 87 CSS checks');
