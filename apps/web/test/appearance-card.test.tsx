import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { THEME_PREFERENCES } from '../src/shell/theme';
import { AppearanceCard, THEME_OPTIONS } from '../src/theme-card';

describe('AppearanceCard', () => {
  it('offers one option for every theme preference', () => {
    expect(THEME_OPTIONS.map((option) => option.value)).toEqual(['system', 'light', 'dark']);
    expect([...THEME_PREFERENCES]).toEqual(THEME_OPTIONS.map((option) => option.value));
    expect(THEME_OPTIONS).toHaveLength(THEME_PREFERENCES.length);
  });

  it('offers System, Light and Dark as one theme radio group', () => {
    const html = renderToStaticMarkup(<AppearanceCard />);
    expect(html).toContain('Appearance');
    expect(html).toContain('<legend>Theme</legend>');
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html.match(/name="brook-theme"/g)).toHaveLength(3);
    expect(html).toContain('value="system"');
    expect(html).toContain('value="light"');
    expect(html).toContain('value="dark"');
    expect(html).toContain('System');
    expect(html).toContain('Light');
    expect(html).toContain('Dark');
    expect(html).toContain('following system');
  });

  it('checks System by default and reports the resolved light theme', () => {
    const html = renderToStaticMarkup(<AppearanceCard />);
    expect(html).toContain(
      '<label class="theme-option selected"><input type="radio" name="brook-theme" checked="" value="system"/>',
    );
    expect(html).not.toMatch(/value="light"[^>]*checked/);
    expect(html).not.toMatch(/value="dark"[^>]*checked/);
    expect(html).toContain('data-resolved-theme="light"');
    expect(html).toContain('Current theme: Light (following system).');
  });

  it('announces the resolved theme politely for screen readers', () => {
    const html = renderToStaticMarkup(<AppearanceCard />);
    expect(html).toMatch(
      /<p[^>]*role="status"[^>]*aria-live="polite"[^>]*data-resolved-theme="light"/,
    );
  });
});
