/**
 * Module-level read-only store for the global `/api/stream` connection.
 *
 * `useGlobalStream()` stays the only producer of the EventSource (one
 * connection for the whole app); it reports connection facts here, and pages
 * subscribe through `useStreamStatus()`. Events are still only invalidation
 * hints: nothing in this module fetches or mutates query data.
 */
import { useSyncExternalStore } from 'react';

export type StreamConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface StreamStatus {
  readonly state: StreamConnectionState;
  /** Max SSE event `at` seen this session (ISO string); null when none yet. */
  readonly lastEventAt: string | null;
  /** Timestamp (ms) of entering the current state; unchanged within a state. */
  readonly since: number;
}

export type StreamSignal =
  | { kind: 'connecting' }
  | { kind: 'open' }
  | { kind: 'error'; readyState: number }
  | { kind: 'message'; data: string };

/** `EventSource.CLOSED` without touching the global at module-eval time. */
export const EVENT_SOURCE_CLOSED: number =
  typeof EventSource !== 'undefined' ? EventSource.CLOSED : 2;

function stateForReadyState(readyState: number): StreamConnectionState {
  return readyState === EVENT_SOURCE_CLOSED ? 'offline' : 'reconnecting';
}

/** Pure: all state transitions live here (IS-10 .. IS-13). */
export function reduceStreamStatus(
  prev: StreamStatus,
  signal: StreamSignal,
  now: number = Date.now(),
): StreamStatus {
  switch (signal.kind) {
    case 'connecting':
    case 'open': {
      const state: StreamConnectionState = signal.kind === 'open' ? 'live' : 'connecting';
      if (state === prev.state) return prev;
      return { state, lastEventAt: prev.lastEventAt, since: now };
    }
    case 'error': {
      const state = stateForReadyState(signal.readyState);
      if (state === prev.state) return prev;
      return { state, lastEventAt: prev.lastEventAt, since: now };
    }
    case 'message': {
      const at = parseSseEventAt(signal.data);
      if (!at) return prev;
      const nextMs = Date.parse(at);
      if (Number.isNaN(nextMs)) return prev;
      const prevMs = prev.lastEventAt ? Date.parse(prev.lastEventAt) : Number.NaN;
      if (!Number.isNaN(prevMs) && prevMs >= nextMs) return prev;
      return { ...prev, lastEventAt: at };
    }
  }
}

/** Extract the `at` timestamp from an SSE payload; invalid payloads yield null. */
export function parseSseEventAt(data: string): string | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (parsed && typeof parsed === 'object') {
      const at = (parsed as { at?: unknown }).at;
      if (typeof at === 'string' && at.length > 0) return at;
    }
  } catch {
    // Malformed payloads are ignored: `at` is only used for the status bar clock.
  }
  return null;
}

/** Visible connection label (copy source: interaction design §12). */
export function connectionLabel(state: StreamConnectionState): string {
  switch (state) {
    case 'connecting':
      return 'Connecting…';
    case 'live':
      return 'Live';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'offline':
      return 'Offline';
  }
}

/** Accessible name of the connection badge (ACT-16). */
export function connectionAriaLabel(state: StreamConnectionState): string {
  return `Connection: ${state}`;
}

/**
 * ISO string or ms timestamp -> local 'HH:MM:SS' (24h). Empty / invalid input
 * (including `0`, meaning "never succeeded") yields ''.
 */
export function formatClockTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number' && value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const INITIAL_STATUS: StreamStatus = { state: 'connecting', lastEventAt: null, since: 0 };

let status: StreamStatus = INITIAL_STATUS;
let beenLive = false;
let opener: (() => void) | null = null;
const listeners = new Set<() => void>();

export function getStreamStatus(): StreamStatus {
  return status;
}

export function subscribeStreamStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Write side: only `useGlobalStream()` calls this. */
export function reportStreamSignal(signal: StreamSignal): void {
  if (signal.kind === 'open') beenLive = true;
  const next = reduceStreamStatus(status, signal);
  if (next === status) return;
  status = next;
  for (const listener of listeners) listener();
}

/** True once the stream has been live in this session (used to detect a reconnect). */
export function hasStreamBeenLive(): boolean {
  return beenLive;
}

/** Register the EventSource (re)opener owned by `useGlobalStream`. */
export function bindStreamOpener(open: () => void): () => void {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

/** Rebuild the same global stream (closes the old EventSource before opening a new one). */
export function requestStreamReconnect(): void {
  opener?.();
}

/** Read-only subscription + the single recovery action exposed to pages. */
export function useStreamStatus(): StreamStatus & { retry: () => void } {
  const current = useSyncExternalStore(subscribeStreamStatus, getStreamStatus, getStreamStatus);
  return { ...current, retry: requestStreamReconnect };
}
