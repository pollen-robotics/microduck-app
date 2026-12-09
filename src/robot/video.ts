/**
 * **One video connection, shared by every screen that shows the duck's eye.**
 *
 * The home screen's camera and the driving page are the same picture from the
 * same robot, and each opening its own WebRTC session meant the picture went
 * black and came back — a second or two of signalling, ICE and a keyframe —
 * every time somebody tapped *Drive my duck* or came back from it. Now the
 * session belongs to the robot's address, not to a screen: a screen takes it
 * with [`useVideo`], and the last one to let go closes it a few seconds later,
 * so going from one screen to the other finds it still open and the picture
 * carries straight on.
 *
 * What the screens get is what each used to keep for itself: the phase, the
 * stream (a `MediaStream` can be shown in any number of `<video>`s), the
 * duck's `robot.state` and the camera's mounting, a way to send a line on the
 * datachannel, and every other line it receives.
 *
 * **Hidden, it closes**, as each screen did: a phone in a pocket must not keep
 * the robot streaming. Shown again with a screen still on it, it reconnects by
 * itself — which is also what the first launch needs: iOS raises its
 * local-network prompt as the first connection goes out, the prompt hides the
 * page, and a connection closed under it used to stay closed until somebody
 * went to drive and back.
 *
 * **And it does not stay stuck.** A connection that fails, or has not come up
 * after [`STALL_MS`], is tried again on its own, a few times, further apart
 * each time; a screen taking the connection while it is down tries again too.
 * Reusing one connection means nothing else would.
 */

import { useEffect, useState } from 'react';
import {
  ensureLocalNetwork,
  subscribeLine,
  videoLine,
  type RobotState,
  type VideoInfo,
} from './api';
import { Session, type Phase } from './webrtc';

/** How long a session outlives its last screen: long enough to cross from one
 *  screen to the next, short enough that leaving does stop the stream. */
const LINGER_MS = 4000;
/** How long a connection may take to come up before it is tried again. */
const STALL_MS = 10_000;
/** Waits before each automatic retry; after the last, the retry arrow. */
const RETRY_MS = [1500, 4000, 8000];

export type VideoNow = {
  phase: Phase;
  stream: MediaStream | null;
  state: RobotState | null;
  info: VideoInfo | null;
};

class Shared {
  private session: Session | null = null;
  private users = 0;
  private closing: number | null = null;
  private retrying: number | null = null;
  private stall: number | null = null;
  private tries = 0;
  /** Bumped by every `connect()` and `close()`: a connection still waiting on
   *  the local-network check when a newer one starts, or when the page hides,
   *  sees the number has moved and gives up rather than opening a second
   *  session nobody holds. On first launch the iOS prompt hides and shows the
   *  page while the first check is pending, which is what used to do it. */
  private attempt = 0;
  private watchers = new Set<() => void>();
  private lines = new Set<(value: unknown) => void>();
  now: VideoNow = { phase: 'idle', stream: null, state: null, info: null };

  constructor(private ip: string) {
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('pagehide', this.hide);
  }

  private set(next: Partial<VideoNow>) {
    this.now = { ...this.now, ...next };
    for (const w of this.watchers) w();
  }

  watch(fn: () => void) {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  onLine(fn: (value: unknown) => void) {
    this.lines.add(fn);
    return () => this.lines.delete(fn);
  }

  send(line: string) {
    this.session?.send(line);
  }

  take() {
    this.users += 1;
    if (this.closing !== null) {
      window.clearTimeout(this.closing);
      this.closing = null;
    }
    const down = ['idle', 'failed', 'closed'].includes(this.now.phase);
    if (!this.session || down) {
      this.tries = 0;
      void this.connect();
    }
  }

  give() {
    this.users = Math.max(0, this.users - 1);
    if (this.users > 0) return;
    this.closing = window.setTimeout(() => {
      this.closing = null;
      if (this.users === 0) this.close();
    }, LINGER_MS);
  }

  private clearTimers() {
    if (this.retrying !== null) window.clearTimeout(this.retrying);
    if (this.stall !== null) window.clearTimeout(this.stall);
    this.retrying = null;
    this.stall = null;
  }

  /** Down without being asked to be: try again later, if anyone is watching. */
  private again() {
    if (this.users === 0 || document.hidden || this.retrying !== null) return;
    const wait = RETRY_MS[this.tries];
    if (wait === undefined) return;
    this.tries += 1;
    this.retrying = window.setTimeout(() => {
      this.retrying = null;
      void this.connect();
    }, wait);
  }

  /** The retry arrow: from nothing, with the automatic tries counted afresh. */
  retry() {
    this.tries = 0;
    void this.connect();
  }

  /** Again, from nothing. */
  async connect() {
    const mine = ++this.attempt;
    this.clearTimers();
    this.session?.close();
    this.session = null;
    try {
      await ensureLocalNetwork();
    } catch {
      if (mine !== this.attempt) return;
      this.set({ phase: 'failed' });
      this.again();
      return;
    }
    // Overtaken by a newer try, closed by the page hiding, or let go of while
    // the permission dialog was up.
    if (mine !== this.attempt || this.users === 0) return;
    const s = new Session(this.ip, {
      onPhase: (phase) => {
        if (s !== this.session) return;
        this.set({ phase });
        if (phase === 'failed' || phase === 'closed') {
          this.clearTimers();
          this.again();
        }
        if (phase === 'connected') {
          this.clearTimers();
          this.tries = 0;
          // Once per session, for every screen on it.
          void subscribeLine(5).then((line) => s.send(line));
          void videoLine().then((line) => s.send(line));
        }
      },
      onStream: (stream) => {
        if (s === this.session) this.set({ stream });
      },
      onLine: (value) => {
        if (s !== this.session) return;
        const line = value as { method?: string; params?: unknown; result?: unknown };
        if (line?.method === 'robot.state' && line.params) this.set({ state: line.params as RobotState });
        else if (line?.method === 'media.video' && line.params) this.set({ info: line.params as VideoInfo });
        else if (line?.result && (line.result as VideoInfo).rotate !== undefined)
          this.set({ info: line.result as VideoInfo });
        for (const fn of this.lines) fn(value);
      },
    });
    this.session = s;
    s.connect();
    // Neither up nor down after a while — signalling that never answered:
    // treat it as down.
    this.stall = window.setTimeout(() => {
      this.stall = null;
      if (s === this.session && this.now.phase !== 'connected') {
        s.close();
        this.session = null;
        this.set({ phase: 'failed' });
        this.again();
      }
    }, STALL_MS);
  }

  private close() {
    this.attempt += 1;
    this.clearTimers();
    this.session?.close();
    this.session = null;
    this.set({ phase: 'closed', stream: null, state: null });
  }

  private hide = () => this.close();

  private visibility = () => {
    if (document.hidden) this.close();
    else if (this.users > 0 && !this.session) {
      this.tries = 0;
      void this.connect();
    }
  };
}

const byAddress = new Map<string, Shared>();

function sharedFor(ip: string): Shared {
  let s = byAddress.get(ip);
  if (!s) {
    s = new Shared(ip);
    byAddress.set(ip, s);
  }
  return s;
}

/** The duck's eye at `ip`, shared with any other screen showing it. `null`
 *  while the address is not known yet. */
export function useVideo(ip: string | null) {
  const shared = ip ? sharedFor(ip) : null;
  const [now, setNow] = useState<VideoNow>(
    shared?.now ?? { phase: 'idle', stream: null, state: null, info: null },
  );

  useEffect(() => {
    if (!shared) return;
    setNow(shared.now);
    const stop = shared.watch(() => setNow(shared.now));
    shared.take();
    return () => {
      stop();
      shared.give();
    };
  }, [shared]);

  return {
    ...now,
    send: (line: string) => shared?.send(line),
    retry: () => shared?.retry(),
    /** Every line the datachannel brings, for a screen's own answers. */
    onLine: (fn: (value: unknown) => void) => shared?.onLine(fn) ?? (() => {}),
  };
}

/** Send `line` on the duck's video datachannel if it is up, else nothing:
 *  for what only travels there (the beak). Says whether it went. */
export function sendIfLive(ip: string | null | undefined, line: string): boolean {
  const s = ip ? byAddress.get(ip) : undefined;
  if (!s || s.now.phase !== 'connected') return false;
  s.send(line);
  return true;
}
