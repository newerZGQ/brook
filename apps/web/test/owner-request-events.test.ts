import { describe, expect, it } from 'vitest';
import { eventLabel } from '../src/pages/ProjectPage';

describe('owner request event labels (AC-7 / CR-8)', () => {
  const titles = new Map([['mr-create', 'Create MR']]);
  const segments = new Map<string, string>();

  it('labels created / resolved / closed owner request events', () => {
    expect(
      eventLabel(
        { type: 'agent.owner_request.created', agentId: 'mr-create', data: {} },
        titles,
        segments,
      ),
    ).toBe('Owner action requested · Create MR');
    expect(
      eventLabel(
        { type: 'agent.owner_request.resolved', agentId: 'mr-create', data: {} },
        titles,
        segments,
      ),
    ).toBe('Owner action resolved · Create MR');
    expect(
      eventLabel(
        { type: 'agent.owner_request.closed', agentId: 'mr-create', data: {} },
        titles,
        segments,
      ),
    ).toBe('Owner action closed · Create MR');
  });
});
