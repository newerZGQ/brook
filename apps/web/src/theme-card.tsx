import { useTheme, type ThemePreference } from './shell/theme';

interface ThemeOption {
  value: ThemePreference;
  label: string;
  hint: string;
}

export const THEME_OPTIONS: readonly ThemeOption[] = [
  {
    value: 'system',
    label: 'System',
    hint: 'Matches your operating system and switches with it.',
  },
  {
    value: 'light',
    label: 'Light',
    hint: 'Always use the light interface.',
  },
  {
    value: 'dark',
    label: 'Dark',
    hint: 'Always use the dark interface.',
  },
];

/**
 * Settings card for the device-local theme preference: follow the system or
 * pin light / dark. The choice applies immediately and is stored in
 * localStorage (no server round-trip).
 */
export function AppearanceCard() {
  const theme = useTheme();
  return (
    <div className="card">
      <div className="card-head">
        <h2>Appearance</h2>
        <span className="muted small">Saved on this device</span>
      </div>
      <p className="muted small">
        Choose how Brook looks. System follows your operating system&apos;s light or dark
        setting and changes automatically when it switches.
      </p>
      <fieldset className="theme-options">
        <legend>Theme</legend>
        {THEME_OPTIONS.map((option) => (
          <label
            key={option.value}
            className={`theme-option${theme.preference === option.value ? ' selected' : ''}`}
          >
            <input
              type="radio"
              name="brook-theme"
              value={option.value}
              checked={theme.preference === option.value}
              onChange={() => theme.setPreference(option.value)}
            />
            <span className="theme-option-copy">
              <span className="theme-option-label">{option.label}</span>
              <span className="theme-option-hint">{option.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p
        className="muted small"
        role="status"
        aria-live="polite"
        data-resolved-theme={theme.resolved}
      >
        Current theme: {theme.resolved === 'dark' ? 'Dark' : 'Light'}
        {theme.preference === 'system' ? ' (following system)' : ''}.
      </p>
    </div>
  );
}
