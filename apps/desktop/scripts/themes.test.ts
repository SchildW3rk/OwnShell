import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { BUILTIN_THEMES, DEFAULT_THEME } from '../src/themes/builtins';
import {
  contrastRatio,
  hexToHsl,
  hslToHex,
  MIN_TEXT_CONTRAST,
  themeTextContrasts,
} from '../src/themes/colors';
import {
  MAX_THEME_BYTES,
  MAX_THEME_NAME,
  parseThemeFile,
  terminalTokens,
  themeSchema,
  themeVariants,
  uiTokens,
} from '../src/themes/model';

test('hex and HSL colors round-trip at CSS variable precision', () => {
  assert.equal(hexToHsl('#ff0000'), '0.0000 100.0000% 50.0000%');
  assert.equal(hslToHex('120 100% 25%'), '#008000');
  assert.equal(hslToHex('-120 100% 50%'), '#0000ff');
  for (const hex of ['#000000', '#ffffff', '#71717a', '#0c0f13', '#06b6d4', '#b48ead', '#000101']) {
    assert.equal(hslToHex(hexToHsl(hex)), hex);
  }
});

test('WCAG text contrast is symmetric and uses linearized sRGB', () => {
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  assert.equal(contrastRatio('#71a755', '#71a755'), 1);
  assert.ok(contrastRatio('#767676', '#ffffff') > MIN_TEXT_CONTRAST);
  assert.ok(contrastRatio('#777777', '#ffffff') < MIN_TEXT_CONTRAST);
  assert.equal(contrastRatio('#777777', '#ffffff'), contrastRatio('#ffffff', '#777777'));
});

test('all eight built-ins provide complete light and dark palettes with readable text and charts', () => {
  assert.equal(BUILTIN_THEMES.length, 8);
  assert.equal(new Set(BUILTIN_THEMES.map(({ id }) => id)).size, 8);
  for (const theme of BUILTIN_THEMES) {
    assert.ok(themeSchema.safeParse(theme).success, theme.id);
    assert.ok(theme.author && theme.license && theme.sourceUrl, theme.id);
    for (const mode of themeVariants) {
      const variant = theme.variants[mode];
      assert.deepEqual(Object.keys(variant.ui).sort(), [...uiTokens].sort());
      assert.deepEqual(Object.keys(variant.terminal).sort(), [...terminalTokens].sort());
      for (const { text, background, ratio } of themeTextContrasts(variant)) {
        assert.ok(
          ratio >= MIN_TEXT_CONTRAST,
          `${theme.id} ${mode} ${text}/${background}: ${ratio}`
        );
      }
      for (const token of ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const) {
        for (const background of ['surface', 'card'] as const) {
          const ratio = contrastRatio(variant.ui[token], variant.ui[background]);
          assert.ok(ratio >= 3, `${theme.id} ${mode} ${token}/${background}: ${ratio}`);
        }
      }
    }
  }
});

test('the OwnShell palette matches the shared CSS defaults', () => {
  const css = readFileSync(resolve(__dirname, '../../../packages/theme/src/colors.css'), 'utf8');
  const [light, dark] = css.split("[data-theme='dark']");
  for (const [mode, declarations] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    const tokens = Object.fromEntries(
      [...declarations.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, hsl]) => [
        name,
        hslToHex(hsl),
      ])
    );
    assert.deepEqual(tokens, DEFAULT_THEME.variants[mode].ui);
  }
});

test('a theme export can be imported without losing colors or attribution', () => {
  for (const theme of BUILTIN_THEMES) {
    assert.deepEqual(parseThemeFile(JSON.stringify(theme, null, 2)), theme);
  }
});

test('theme import rejects unknown or missing fields, unsafe values and oversized files', () => {
  const invalid = [
    { ...DEFAULT_THEME, extra: true },
    { ...DEFAULT_THEME, id: ' OwnShell ' },
    { ...DEFAULT_THEME, name: '' },
    { ...DEFAULT_THEME, name: 'ø'.repeat(MAX_THEME_NAME + 1) },
    { ...DEFAULT_THEME, sourceUrl: 'javascript:alert(1)' },
    { ...DEFAULT_THEME, variants: { light: DEFAULT_THEME.variants.light } },
    JSON.parse(JSON.stringify(DEFAULT_THEME).replace('"background":', '"__proto__":')),
  ];
  for (const candidate of invalid) {
    assert.throws(() => parseThemeFile(JSON.stringify(candidate)));
  }
  for (const color of [
    '#123',
    'red',
    '#ff0000\n',
    '#ff000000',
    'hsl(0 100% 50%)',
    '#ff0000; color:red',
  ]) {
    const theme = structuredClone(DEFAULT_THEME);
    theme.variants.light.ui.primary = color;
    assert.throws(() => parseThemeFile(JSON.stringify(theme)), color);
  }
  const theme = structuredClone(DEFAULT_THEME);
  Object.assign(theme.variants.dark.terminal, { extra: '#ffffff' });
  assert.throws(() => parseThemeFile(JSON.stringify(theme)));
  assert.throws(() => parseThemeFile('{'));
  assert.throws(
    () => parseThemeFile(JSON.stringify(DEFAULT_THEME) + ' '.repeat(MAX_THEME_BYTES)),
    /size limit/
  );
  assert.throws(
    () => parseThemeFile(JSON.stringify({ name: 'ü'.repeat(MAX_THEME_BYTES / 2) })),
    /size limit/
  );
});
