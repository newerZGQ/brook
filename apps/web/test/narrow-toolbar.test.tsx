import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NarrowToolbar } from '../src/shell/NarrowToolbar';
import type { NarrowToolbarProps } from '../src/shell/NarrowToolbar';

function render(overrides: Partial<NarrowToolbarProps> = {}): string {
  return renderToStaticMarkup(
    <NarrowToolbar
      leftOpen={false}
      leftTriggerRef={createRef()}
      onToggleLeft={() => {}}
      showRight
      rightOpen={false}
      rightTriggerRef={createRef()}
      onToggleRight={() => {}}
      moreOpen={false}
      moreTriggerRef={createRef()}
      onToggleMore={() => {}}
      inboxCount={0}
      conversationTitle="会话列表图标化"
      conversationDetail="Simulated agent · fake-chat · 12/31/2026, 10:43:39 PM"
      {...overrides}
    />,
  );
}

describe('NarrowToolbar icon triggers', () => {
  it('renders the three triggers as icon-only buttons with their names kept', () => {
    const html = render();
    for (const name of ['Conversation list', 'Sidebar', 'More']) {
      expect(html).toContain(`aria-label="${name}"`);
      // No long button copy left in the bar.
      expect(html).not.toContain(`>${name}<`);
    }
    expect(html.match(/<svg/g) ?? []).toHaveLength(3);
    expect(html).toContain('class="icon-button shell-toolbar-trigger"');
  });

  it('centers the open conversation title with the full detail in its tooltip', () => {
    const html = render();
    expect(html).toContain(
      'title="会话列表图标化\nSimulated agent · fake-chat · 12/31/2026, 10:43:39 PM"',
    );
    expect(html).toContain('>会话列表图标化</div>');
  });

  it('renders the page title in the centered slot when pageTitle is passed', () => {
    const html = render({
      conversationTitle: undefined,
      conversationDetail: undefined,
      pageTitle: 'Board',
    });
    expect(html).toContain('<div class="shell-toolbar-title" title="Board">Board</div>');
  });

  it('renders an empty title slot when no conversation is open', () => {
    const html = render({ conversationTitle: undefined, conversationDetail: undefined });
    expect(html).toContain('<div class="shell-toolbar-title"></div>');
  });

  it('keeps the inbox count inside the More trigger', () => {
    const html = render({ inboxCount: 3 });
    expect(html).toContain('aria-describedby="shell-more-inbox-count-toolbar"');
    expect(html).toContain('shell-more-count shell-toolbar-count');
    expect(html).toContain('3 pending');
  });

  it('shows the registered page title when no conversation is open', () => {
    const html = render({
      conversationTitle: undefined,
      conversationDetail: undefined,
      pageTitle: 'Triggers',
    });
    expect(html).toContain('>Triggers</div>');
  });

  it('prefers the open conversation title over the page title', () => {
    const html = render({ pageTitle: 'Triggers' });
    expect(html).toContain('>会话列表图标化</div>');
    expect(html).not.toContain('>Triggers</div>');
  });

  it('hides the sidebar trigger outside conversation routes', () => {
    const html = render({ showRight: false, conversationTitle: undefined });
    expect(html).not.toContain('aria-label="Sidebar"');
  });
});
