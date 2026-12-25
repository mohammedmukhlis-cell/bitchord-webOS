/** Chromium 87 CSS/JS downgrades used by the webOS Vite build. */

export function flattenCssAtLayers(code: string): string {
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

function matchingParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++;
    if (code[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
    else if (body[i] === ',' && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(body.slice(start).trim());
  return parts.filter(Boolean);
}

export function replaceColorMix(code: string): string {
  let output = code;
  while (output.includes('color-mix(')) {
    const start = output.indexOf('color-mix(');
    const end = matchingParen(output, start + 'color-mix'.length);
    if (end < 0) break;
    const body = output.slice(start + 'color-mix('.length, end);
    const argumentsList = splitTopLevel(body);
    const rawOperands = argumentsList.slice(1);
    const transparentPattern = /^transparent(?:\s+[-+]?(?:\d*\.?\d+)%?)?$/i;
    const transparentOperand = rawOperands.find((operand) => transparentPattern.test(operand));
    const colorOperand = rawOperands.find((operand) => !transparentPattern.test(operand));
    let fallback = rawOperands
      .map((operand) => operand.replace(/\s+[-+]?(?:\d*\.?\d+)%$/, '').trim())
      .find((operand) => operand && !/^transparent$/i.test(operand)) ?? 'transparent';
    const color = colorOperand?.replace(/\s+[-+]?(?:\d*\.?\d+)%$/, '').trim();
    if (transparentOperand && colorOperand && color) {
      const colorPercent = colorOperand.match(/\s+([-+]?(?:\d*\.?\d+))%$/)?.[1];
      const transparentPercent = transparentOperand.match(/\s+([-+]?(?:\d*\.?\d+))%$/)?.[1];
      const colorWeight =
        colorPercent === undefined ? (transparentPercent === undefined ? 50 : 100 - Number(transparentPercent)) : Number(colorPercent);
      const transparentWeight =
        transparentPercent === undefined ? (colorPercent === undefined ? 50 : 100 - Number(colorPercent)) : Number(transparentPercent);
      const totalWeight = colorWeight + transparentWeight;
      const opacity = totalWeight === 0 ? 0 : Math.max(0, Math.min(1, colorWeight / totalWeight));
      fallback = color === 'var(--systemPrimary)' || color === '#fff' || color === '#ffffff' || color === 'white'
        ? `rgba(255, 255, 255, ${opacity})`
        : color;
    }
    output = output.slice(0, start) + fallback + output.slice(end + 1);
  }
  return output;
}

/** Drop `:has()` rules by rewriting them to a selector that never matches. */
export function replaceHasSelectors(code: string): string {
  let output = code;
  while (output.includes(':has(')) {
    const start = output.indexOf(':has(');
    const end = matchingParen(output, start + ':has'.length);
    if (end < 0) break;
    output = output.slice(0, start) + ':not(*)' + output.slice(end + 1);
  }
  return output;
}

function selectorBounds(code: string, at: number): { start: number; end: number } {
  let start = at;
  let depth = 0;
  while (start > 0) {
    const ch = code[start - 1]!;
    if (ch === ')') depth++;
    else if (ch === '(') depth--;
    else if (depth === 0 && (ch === '{' || ch === '}' || ch === ',')) break;
    start--;
  }
  let end = at;
  depth = 0;
  while (end < code.length) {
    const ch = code[end]!;
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && (ch === '{' || ch === '}' || ch === ',')) break;
    end++;
  }
  return { start, end };
}

function expandSelectorList(code: string, pseudo: ':is(' | ':where('): string {
  let output = code;
  let guard = 0;
  while (output.includes(pseudo) && guard++ < 5000) {
    const at = output.indexOf(pseudo);
    const open = at + pseudo.length - 1;
    const close = matchingParen(output, open);
    if (close < 0) break;
    const args = splitTopLevel(output.slice(open + 1, close));
    const { start, end } = selectorBounds(output, at);
    const prefix = output.slice(start, at);
    const suffix = output.slice(close + 1, end);
    const expanded = (args.length ? args : ['*']).map((arg) => `${prefix}${arg}${suffix}`).join(',');
    output = output.slice(0, start) + expanded + output.slice(end);
  }
  return output;
}

export function expandIsWhereSelectors(code: string): string {
  return expandSelectorList(expandSelectorList(code, ':is('), ':where(');
}

export function replaceViewportUnits(code: string): string {
  return code.replace(/(\d*\.?\d+)(dvh|svh|lvh)\b/g, '$1vh').replace(/(\d*\.?\d+)(dvw|svw|lvw)\b/g, '$1vw');
}

export function prefixMaskImage(code: string): string {
  return code.replace(/(^|[^-\w])mask-image\s*:/g, '$1-webkit-mask-image:');
}

/** Chromium 87 ignores `aspect-ratio`; keep the declaration and rely on existing `@supports` fallbacks. */
export function replaceAspectRatio(code: string): string {
  return code;
}

export function replaceOklab(code: string): string {
  return code
    .replace(/\s+in\s+oklab\b/gi, '')
    .replace(/\s+in\s+oklch\b/gi, '')
    .replace(/\s+in\s+srgb\b/gi, '')
    .replace(/oklab\([^)]*\)/gi, 'rgb(128, 128, 128)')
    .replace(/oklch\([^)]*\)/gi, 'rgb(128, 128, 128)');
}

export function replaceContainIntrinsicSize(code: string): string {
  return code.replace(/contain-intrinsic-size\s*:\s*auto\s+/gi, 'contain-intrinsic-size:');
}

export function replaceLinearEasing(code: string): string {
  return code.replace(/linear\((?:[^()]|\([^()]*\))*\)/g, 'cubic-bezier(0.22, 1, 0.36, 1)');
}

function scaleValue(raw: string): string {
  const value = raw.trim();
  if (value.endsWith('%')) {
    const numeric = Number(value.slice(0, -1));
    return Number.isFinite(numeric) ? String(numeric / 100) : '1';
  }
  return value;
}

export function replaceIndividualTransforms(code: string): string {
  return code.replace(/\{([^{}]+)\}/g, (block, body: string) => {
    const translate = /(?:^|;)\s*translate\s*:\s*([^;]+)/i.exec(body);
    const scale = /(?:^|;)\s*scale\s*:\s*([^;]+)/i.exec(body);
    if (!translate && !scale) return block;
    const existing = /(?:^|;)\s*transform\s*:\s*([^;]+)/i.exec(body);
    let next = body
      .replace(/(?:^|;)\s*translate\s*:\s*[^;]+;?/gi, ';')
      .replace(/(?:^|;)\s*scale\s*:\s*[^;]+;?/gi, ';')
      .replace(/(?:^|;)\s*transform\s*:\s*[^;]+;?/gi, ';')
      .replace(/transition-property\s*:\s*([^;]+)/gi, (_match, props: string) =>
        `transition-property:${props.replace(/\b(?:scale|translate)\b/g, 'transform')}`,
      );
    const parts: string[] = [];
    if (existing?.[1] && existing[1].trim() !== 'none') parts.push(existing[1].trim());
    if (translate) {
      const raw = translate[1]!.trim();
      if (raw !== 'none') {
        const vals = raw.split(/\s+/);
        parts.push(vals.length > 1 ? `translate(${vals[0]},${vals[1]})` : `translate(${vals[0]},0)`);
      }
    }
    if (scale) {
      const raw = scale[1]!.trim();
      if (raw !== 'none') {
        const vals = raw.split(/\s+/).map(scaleValue);
        parts.push(vals.length > 1 ? `scale(${vals[0]},${vals[1]})` : `scale(${vals[0]})`);
      }
    }
    const transform = parts.length ? parts.join(' ') : 'none';
    return `{${next};transform:${transform};}`;
  });
}

export function replaceContainerQueries(code: string): string {
  return code
    .replace(/@container\s*\(\s*width\s*<=\s*(\d+)px\s*\)/g, '@media (max-width:$1px)')
    .replace(/@container\s*\(\s*width\s*>=\s*(\d+)px\s*\)/g, '@media (min-width:$1px)')
    .replace(/@container[^{]*\{/g, '@media all{');
}

/** `overflow: clip` landed in Chromium 90; Chromium 87 drops the declaration. */
export function replaceOverflowClip(code: string): string {
  return code
    .replace(/overflow-x\s*:\s*clip\b/g, 'overflow-x:hidden')
    .replace(/overflow-y\s*:\s*clip\b/g, 'overflow-y:hidden')
    .replace(/overflow\s*:\s*clip\s+visible\b/g, 'overflow:hidden visible')
    .replace(/overflow\s*:\s*visible\s+clip\b/g, 'overflow:visible hidden')
    .replace(/overflow\s*:\s*clip\s+hidden\b/g, 'overflow:hidden')
    .replace(/overflow\s*:\s*hidden\s+clip\b/g, 'overflow:hidden')
    .replace(/overflow\s*:\s*clip\b/g, 'overflow:hidden');
}

export function downgradeCss(code: string): string {
  return replaceIndividualTransforms(
    replaceLinearEasing(
      replaceContainIntrinsicSize(
        replaceOklab(
          replaceOverflowClip(
            prefixMaskImage(
              replaceAspectRatio(
                replaceViewportUnits(
                  expandIsWhereSelectors(
                    replaceHasSelectors(
                      replaceColorMix(
                        replaceContainerQueries(flattenCssAtLayers(code)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

export function downgradeJsEmbeddedCss(code: string): string {
  return replaceContainIntrinsicSize(
    replaceOklab(
      replaceOverflowClip(
        prefixMaskImage(
          replaceViewportUnits(
            expandIsWhereSelectors(
              replaceHasSelectors(
                replaceColorMix(replaceContainerQueries(code)),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
