import { readFileSync, statSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const asset = (name: string) => new URL(`../public/${name}`, import.meta.url);
const readAsset = (name: string) => readFileSync(asset(name));
const sizeOf = (name: string) => statSync(asset(name)).size;

const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const head = indexHtml.slice(indexHtml.indexOf('<head>'), indexHtml.indexOf('</head>'));

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(bytes: Buffer) {
  expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
  const chunks: string[] = [];
  let offset = 8;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const expectedCrc = bytes.readUInt32BE(offset + 8 + length);
    const actualCrc = crc32(bytes.subarray(offset + 4, offset + 8 + length)) >>> 0;
    expect(actualCrc, `CRC of ${type} chunk`).toBe(expectedCrc);
    chunks.push(type);
    offset += 12 + length;
  }
  expect(chunks[0]).toBe('IHDR');
  expect(chunks.at(-1)).toBe('IEND');
  expect(offset).toBe(bytes.length);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** IHDR colour type: 2 = truecolour RGB (no alpha), 6 = truecolour + alpha. */
function pngColorType(bytes: Buffer) {
  expect(bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
  expect(bytes.toString('latin1', 12, 16)).toBe('IHDR');
  return bytes[25];
}

describe('site icons in apps/web/public', () => {
  it('ships the four icon assets Vite copies to dist root', () => {
    for (const name of ['brook-icon.svg', 'favicon.svg', 'favicon-32.png', 'favicon-16.png']) {
      expect(sizeOf(name)).toBeGreaterThan(0);
    }
  });

  it('keeps the SVG sources within the 2 KB budget', () => {
    expect(sizeOf('brook-icon.svg')).toBeLessThan(2 * 1024);
    expect(sizeOf('favicon.svg')).toBeLessThan(2 * 1024);
  });

  it('keeps both PNGs within the combined 5 KB budget and at their declared sizes', () => {
    expect(sizeOf('favicon-32.png') + sizeOf('favicon-16.png')).toBeLessThan(5 * 1024);
    expect(pngSize(readAsset('favicon-32.png'))).toEqual({ width: 32, height: 32 });
    expect(pngSize(readAsset('favicon-16.png'))).toEqual({ width: 16, height: 16 });
  });

  it('ships an opaque 180x180 apple-touch-icon within the 12 KB budget', () => {
    // Full-bleed RGB only: iOS applies its own squircle mask, so a transparent
    // corner or rounded edge would show up as a dark notch on the home screen.
    const bytes = readAsset('apple-touch-icon.png');
    expect(sizeOf('apple-touch-icon.png')).toBeLessThan(12 * 1024);
    expect(pngSize(bytes)).toEqual({ width: 180, height: 180 });
    expect(pngColorType(bytes), 'IHDR colour type (2 = RGB, no alpha channel)').toBe(2);
  });
});

describe('icon links in apps/web/index.html', () => {
  it('declares root-relative SVG and PNG favicons plus the theme colour in <head>', () => {
    expect(head).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />');
    expect(head).toContain(
      '<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png" />',
    );
    expect(head).toContain(
      '<link rel="icon" href="/favicon-16.png" sizes="16x16" type="image/png" />',
    );
    expect(head).toContain('<meta name="theme-color" content="#1d4ed8" />');
  });

  it('declares the apple-touch-icon for the home screen with a site-root path', () => {
    const link = '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />';
    expect(head).toContain(link);
    expect(head.indexOf(link)).toBeGreaterThan(
      head.indexOf('<link rel="icon" href="/favicon-16.png" sizes="16x16" type="image/png" />'),
    );
    expect(link).toMatch(/href="\/[^"]+"/);
  });

  it('places every icon link after <title> and points at site-root paths', () => {
    const titleEnd = head.indexOf('</title>');
    const iconLinks = head.match(/<link rel="icon"[^>]*>/g) ?? [];
    expect(iconLinks).toHaveLength(3);
    for (const link of iconLinks) {
      expect(head.indexOf(link)).toBeGreaterThan(titleEnd);
      expect(link).toMatch(/href="\/[^"]+"/);
    }
  });
});
