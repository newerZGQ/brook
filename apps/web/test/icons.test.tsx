import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ActionIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CountBadge,
  FailedIcon,
  GateIcon,
  IconButton,
  IconLink,
  NotRunIcon,
  PassedIcon,
  PauseIcon,
  PlayIcon,
  QuestionIcon,
  RefreshIcon,
  RunningIcon,
  SearchIcon,
  SignalIcon,
  StatusIcon,
} from '../src/icons';

const ICONS = {
  RefreshIcon,
  PauseIcon,
  PlayIcon,
  SignalIcon,
  FailedIcon,
  RunningIcon,
  NotRunIcon,
  PassedIcon,
  QuestionIcon,
  GateIcon,
  SearchIcon,
  CloseIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ActionIcon,
};

describe('icons', () => {
  it('renders every glyph as a decorative 16-grid svg', () => {
    for (const [name, Icon] of Object.entries(ICONS)) {
      const html = renderToStaticMarkup(<Icon size={16} className="probe" />);
      expect(html, name).toContain('<svg');
      expect(html, name).toContain('viewBox="0 0 16 16"');
      expect(html, name).toContain('aria-hidden="true"');
      expect(html, name).toContain('focusable="false"');
      expect(html, name).toContain('class="probe"');
      expect(html, name).toContain('stroke="currentColor"');
    }
  });
});

describe('IconButton / IconLink naming contract (AC-44)', () => {
  it('renders aria-label and title on icon-only buttons', () => {
    const html = renderToStaticMarkup(
      <IconButton label="Refresh" title="Reload data" icon={<RefreshIcon />} />,
    );
    expect(html).toMatch(/^<button/);
    expect(html).toContain('type="button"');
    expect(html).toContain('class="icon-button"');
    expect(html).toContain('aria-label="Refresh"');
    expect(html).toContain('title="Reload data"');
    expect(html).not.toContain('aria-busy');
    expect(html).not.toContain('disabled');
  });

  it('sets disabled + aria-busy while loading and keeps aria-label unchanged', () => {
    const html = renderToStaticMarkup(
      <IconButton label="Refresh" title="Reload data" icon={<RefreshIcon />} loading />,
    );
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="Refresh"');
  });

  it('passes popup / expansion attributes when provided', () => {
    const html = renderToStaticMarkup(
      <IconButton
        label="More actions"
        title="More actions"
        icon={<CloseIcon />}
        expanded
        controls="panel-1"
        haspopup="menu"
      />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="panel-1"');
    expect(html).toContain('aria-haspopup="menu"');
  });

  it('renders IconLink as an anchor with the same naming contract', () => {
    const html = renderToStaticMarkup(
      <StaticRouter location="/board">
        <IconLink label="Open inbox" title="Open inbox" icon={<ChevronRightIcon />} to="/inbox" />
      </StaticRouter>,
    );
    expect(html).toMatch(/^<a/);
    expect(html).toContain('href="/inbox"');
    expect(html).toContain('aria-label="Open inbox"');
    expect(html).toContain('title="Open inbox"');
    expect(html).toContain('class="icon-button"');
  });
});

describe('StatusIcon / CountBadge', () => {
  it('exposes role=img + aria-label when a label is given', () => {
    const html = renderToStaticMarkup(<StatusIcon status="failed" label="Failed" />);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Failed"');
    expect(html).toContain('<svg');
  });

  it('renders a decorative glyph when no label is given', () => {
    const html = renderToStaticMarkup(<StatusIcon status="running" size={14} className="x" />);
    expect(html).not.toContain('role="img"');
    expect(html).toContain('width="14"');
    expect(html).toContain('class="x"');
  });

  it('gives every project status a different glyph', () => {
    const renders = (['not_run', 'running', 'paused', 'passed', 'failed'] as const).map(
      (status) => renderToStaticMarkup(<StatusIcon status={status} />),
    );
    expect(new Set(renders).size).toBe(5);
  });

  it('renders the count badge text', () => {
    expect(renderToStaticMarkup(<CountBadge count={3} />)).toContain('>3<');
  });
});
