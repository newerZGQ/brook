import { describe, expect, it, vi } from 'vitest';
import {
  bindStreamOpener,
  connectionAriaLabel,
  connectionLabel,
  formatClockTime,
  getStreamStatus,
  hasStreamBeenLive,
  parseSseEventAt,
  reduceStreamStatus,
  reportStreamSignal,
  requestStreamReconnect,
  subscribeStreamStatus,
  type StreamStatus,
} from '../src/streamStatus';

const CONNECTING: StreamStatus = { state: 'connecting', lastEventAt: null, since: 0 };

describe('reduceStreamStatus (IS-10 … IS-13)', () => {
  it('walks connecting → live → reconnecting → live → offline → connecting', () => {
    let status = reduceStreamStatus(CONNECTING, { kind: 'open' }, 100);
    expect(status.state).toBe('live');
    expect(status.since).toBe(100);

    status = reduceStreamStatus(status, { kind: 'error', readyState: 0 }, 200);
    expect(status.state).toBe('reconnecting');
    expect(status.since).toBe(200);

    status = reduceStreamStatus(status, { kind: 'open' }, 300);
    expect(status.state).toBe('live');

    status = reduceStreamStatus(status, { kind: 'error', readyState: 2 }, 400);
    expect(status.state).toBe('offline');
    expect(status.since).toBe(400);

    status = reduceStreamStatus(status, { kind: 'connecting' }, 500);
    expect(status.state).toBe('connecting');
    expect(status.since).toBe(500);
  });

  it('keeps `since` when the same state is reported again', () => {
    const reconnecting = reduceStreamStatus(
      CONNECTING,
      { kind: 'error', readyState: 0 },
      100,
    );
    const again = reduceStreamStatus(reconnecting, { kind: 'error', readyState: 0 }, 999);
    expect(again).toBe(reconnecting);
    expect(again.since).toBe(100);

    const offline = reduceStreamStatus(reconnecting, { kind: 'error', readyState: 2 }, 150);
    const offlineAgain = reduceStreamStatus(offline, { kind: 'error', readyState: 2 }, 200);
    expect(offlineAgain.since).toBe(150);
  });

  it('tracks the max event `at` without touching connection state', () => {
    let status = reduceStreamStatus(CONNECTING, { kind: 'open' }, 100);
    status = reduceStreamStatus(
      status,
      { kind: 'message', data: JSON.stringify({ type: 'project.changed', at: '2027-01-01T09:15:42.000Z' }) },
      110,
    );
    expect(status.state).toBe('live');
    expect(status.since).toBe(100);
    expect(status.lastEventAt).toBe('2027-01-01T09:15:42.000Z');

    const older = reduceStreamStatus(
      status,
      { kind: 'message', data: JSON.stringify({ at: '2027-01-01T09:00:00.000Z' }) },
      120,
    );
    expect(older).toBe(status);

    const newer = reduceStreamStatus(
      status,
      { kind: 'message', data: JSON.stringify({ at: '2027-01-01T09:15:43.000Z' }) },
      130,
    );
    expect(newer.lastEventAt).toBe('2027-01-01T09:15:43.000Z');
  });

  it('ignores malformed or missing `at` values', () => {
    const start = reduceStreamStatus(CONNECTING, { kind: 'open' }, 100);
    expect(reduceStreamStatus(start, { kind: 'message', data: 'not json' }, 110)).toBe(start);
    expect(reduceStreamStatus(start, { kind: 'message', data: '{}' }, 110)).toBe(start);
    expect(
      reduceStreamStatus(start, { kind: 'message', data: JSON.stringify({ at: 42 }) }, 110),
    ).toBe(start);
    expect(
      reduceStreamStatus(start, { kind: 'message', data: JSON.stringify({ at: 'nope' }) }, 110),
    ).toBe(start);
  });
});

describe('parseSseEventAt', () => {
  it('reads a string `at` and rejects everything else', () => {
    expect(parseSseEventAt(JSON.stringify({ at: '2027-01-01T09:15:42.113Z' }))).toBe(
      '2027-01-01T09:15:42.113Z',
    );
    expect(parseSseEventAt('{"type":"project.changed"}')).toBeNull();
    expect(parseSseEventAt('{')).toBeNull();
    expect(parseSseEventAt('null')).toBeNull();
    expect(parseSseEventAt('{"at":""}')).toBeNull();
    expect(parseSseEventAt('{"at":123}')).toBeNull();
  });
});

describe('formatClockTime', () => {
  it('formats local HH:MM:SS with 24-hour zero padding', () => {
    const local = new Date(2027, 0, 1, 7, 5, 9);
    expect(formatClockTime(local.toISOString())).toBe('07:05:09');
    expect(formatClockTime(local.getTime())).toBe('07:05:09');
  });

  it('returns an empty string for missing, invalid or never-set values', () => {
    expect(formatClockTime(null)).toBe('');
    expect(formatClockTime(undefined)).toBe('');
    expect(formatClockTime('')).toBe('');
    expect(formatClockTime('not-a-date')).toBe('');
    expect(formatClockTime(0)).toBe('');
  });
});

describe('connection labels (ACT-16)', () => {
  it('has the four visible labels and the aria labels', () => {
    expect(connectionLabel('connecting')).toBe('Connecting…');
    expect(connectionLabel('live')).toBe('Live');
    expect(connectionLabel('reconnecting')).toBe('Reconnecting…');
    expect(connectionLabel('offline')).toBe('Offline');
    expect(connectionAriaLabel('connecting')).toBe('Connection: connecting');
    expect(connectionAriaLabel('live')).toBe('Connection: live');
    expect(connectionAriaLabel('reconnecting')).toBe('Connection: reconnecting');
    expect(connectionAriaLabel('offline')).toBe('Connection: offline');
  });
});

describe('module store', () => {
  it('starts connecting, notifies subscribers and exposes the reconnect hook', () => {
    expect(getStreamStatus().state).toBe('connecting');
    expect(hasStreamBeenLive()).toBe(false);

    const listener = vi.fn();
    const unsubscribe = subscribeStreamStatus(listener);

    // Re-reporting "connecting" while already connecting does not notify.
    reportStreamSignal({ kind: 'connecting' });
    expect(listener).not.toHaveBeenCalled();

    reportStreamSignal({ kind: 'open' });
    expect(getStreamStatus().state).toBe('live');
    expect(hasStreamBeenLive()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    let reopened = 0;
    const unbind = bindStreamOpener(() => {
      reopened += 1;
    });
    requestStreamReconnect();
    expect(reopened).toBe(1);
    unbind();
    requestStreamReconnect();
    expect(reopened).toBe(1);

    reportStreamSignal({
      kind: 'message',
      data: JSON.stringify({ at: '2027-01-01T09:15:42.000Z' }),
    });
    expect(getStreamStatus().lastEventAt).toBe('2027-01-01T09:15:42.000Z');

    reportStreamSignal({ kind: 'error', readyState: 2 });
    expect(getStreamStatus().state).toBe('offline');
    unsubscribe();
  });
});
