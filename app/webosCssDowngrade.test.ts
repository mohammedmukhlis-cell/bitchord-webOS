import { describe, expect, it } from 'vitest';
import {
  downgradeCss,
  expandIsWhereSelectors,
  prefixMaskImage,
  replaceHasSelectors,
  replaceOklab,
  replaceContainIntrinsicSize,
  replaceIndividualTransforms,
  replaceLinearEasing,
  replaceOverflowClip,
  replaceViewportUnits,
  downgradeJsEmbeddedCss,
} from './webosCssDowngrade';

describe('webOS CSS downgrade', () => {
  it('rewrites :has() to a selector that never matches', () => {
    expect(replaceHasSelectors('.row:has([data-open]){opacity:0}')).toBe('.row:not(*){opacity:0}');
    expect(replaceHasSelectors('.row:has([data-open]){opacity:0}')).not.toContain(':not(.never)');
  });

  it('expands :is() and :where() lists', () => {
    expect(expandIsWhereSelectors('.lyrics-line:is(.active, .pre-active){opacity:1}')).toBe(
      '.lyrics-line.active,.lyrics-line.pre-active{opacity:1}',
    );
  });

  it('rewrites dynamic viewport units and prefixes mask-image', () => {
    expect(replaceViewportUnits('height:100dvh;width:50svw')).toBe('height:100vh;width:50vw');
    expect(prefixMaskImage('mask-image:linear-gradient(#000,transparent)')).toBe(
      '-webkit-mask-image:linear-gradient(#000,transparent)',
    );
  });

  it('downgrades a mixed stylesheet for Chromium 87', () => {
    const output = downgradeCss(
      '.a:is(.b,.c){color:color-mix(in srgb, red, blue);aspect-ratio:16/9;height:100dvh;mask-image:none}:has(.x){display:none}',
    );
    expect(output).not.toContain(':is(');
    expect(output).not.toContain(':has(');
    expect(output).not.toContain('color-mix(');
    expect(output).not.toContain('100dvh');
    expect(output).toContain('aspect-ratio:16/9');
    expect(output).toContain('-webkit-mask-image');
    expect(output).toContain(':not(*)');
  });

  it('rewrites overflow clip to hidden for Chromium 87', () => {
    expect(replaceOverflowClip('.truncate{overflow:clip visible}')).toBe('.truncate{overflow:hidden visible}');
    expect(replaceOverflowClip('overflow-x:clip')).toBe('overflow-x:hidden');
  });

  it('strips color interpolation functions Chromium 87 cannot parse', () => {
    expect(replaceOklab('linear-gradient(90deg in oklab, red, blue)')).toBe('linear-gradient(90deg, red, blue)');
    expect(replaceOklab('linear-gradient(90deg in srgb, red, blue)')).toBe('linear-gradient(90deg, red, blue)');
  });

  it('drops the auto keyword from contain-intrinsic-size and lowers translate/scale', () => {
    expect(replaceContainIntrinsicSize('contain-intrinsic-size:auto 280px')).toBe('contain-intrinsic-size:280px');
    expect(replaceIndividualTransforms('.x{translate:-50% 0;scale:1.05}')).toContain('transform:translate(-50%,0) scale(1.05)');
    expect(replaceLinearEasing('--spring:linear(0, 1)')).toContain('cubic-bezier');
  });

  it('does not rewrite JavaScript object literals or linear calls', () => {
    const source = 'const x={scale:1,y:2};linear(0,1)';
    expect(downgradeJsEmbeddedCss(source)).toBe(source);
  });

  it('lowers translate none and percentage scales without invalid transform values', () => {
    const none = replaceIndividualTransforms('.x{translate:none}');
    expect(none).not.toContain('translateX(none)');
    expect(none).toContain('transform:none');
    const scaled = replaceIndividualTransforms('.x{scale:400%}');
    expect(scaled).toContain('transform:scale(4)');
    expect(scaled).not.toContain('scale(400%)');
    expect(replaceIndividualTransforms('.x{transform:rotate(2deg);scale:1.1}')).toContain('transform:rotate(2deg) scale(1.1)');
  });
});
