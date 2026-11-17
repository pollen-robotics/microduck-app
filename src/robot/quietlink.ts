/**
 * The video connection with nobody watching: for a robot whose `btd` is too
 * old to route the games, sing and light over Bluetooth.
 *
 * `mediad` has always routed them on the datachannel, and the datachannel
 * only comes with a video session — `webrtcsink` creates it per consumer, so
 * there is no asking for one without the other. So this opens the session,
 * **never attaches the picture to anything**, sends the switches one at a
 * time, waits for each answer by its id, and closes. The switches outlive
 * the session: they are held by `robotd`, not by whoever threw them.
 *
 * Wifi is the price, and the only one: no screen to open, no video to look at.
 */

import {
  ensureLocalNetwork,
  modeLine,
  MODE_ID_BASE,
  MODE_ORDER,
  netStatus,
  type OverBle,
  type PlayMode,
} from './api';
import { Session } from './webrtc';

/** Long enough for a first connection on a slow network; the switches are quick after. */
const CONNECT_MS = 15000;
const ANSWER_MS = 5000;

/** Send these switches over a hidden video session. Throws, in words, when it cannot. */
export async function overVideo(switches: { mode: PlayMode; on: boolean }[]): Promise<OverBle[]> {
  const net = await netStatus();
  if (!net.ip4) {
    throw new Error('This duck is too old to play over Bluetooth, and it is not on wifi. Connect it to wifi, or update it.');
  }
  await ensureLocalNetwork();

  const waiting = new Map<number, (reply: OverBle) => void>();
  let connected: () => void = () => {};
  let failed: (why: string) => void = () => {};
  const up = new Promise<void>((resolve, reject) => {
    connected = resolve;
    failed = (why) => reject(new Error(why));
  });

  const session = new Session(net.ip4, {
    onPhase: (phase, detail) => {
      if (phase === 'connected') connected();
      if (phase === 'failed' || phase === 'closed') failed(detail ?? 'The connection to the duck closed.');
    },
    // Deliberately nowhere: nobody asked to see anything.
    onStream: () => {},
    onLine: (value) => {
      const line = value as {
        id?: number;
        result?: { accepted?: boolean; reason?: string | null };
        error?: { message?: string };
      };
      if (typeof line?.id !== 'number') return;
      const done = waiting.get(line.id);
      if (!done) return;
      waiting.delete(line.id);
      done(
        line.error
          ? { over_ble: false, accepted: false, reason: line.error.message ?? null }
          : { over_ble: false, accepted: line.result?.accepted ?? true, reason: line.result?.reason ?? null },
      );
    },
  });

  const timer = window.setTimeout(() => failed('The duck did not answer over wifi.'), CONNECT_MS);
  session.connect();
  try {
    await up;
    window.clearTimeout(timer);
    const replies: OverBle[] = [];
    for (const s of switches) {
      const id = MODE_ID_BASE + MODE_ORDER.indexOf(s.mode);
      const answered = new Promise<OverBle>((resolve) => {
        waiting.set(id, resolve);
        window.setTimeout(() => {
          if (waiting.delete(id)) resolve({ over_ble: false, accepted: false, reason: 'The duck did not answer.' });
        }, ANSWER_MS);
      });
      session.send(await modeLine(s.mode, s.on));
      replies.push(await answered);
    }
    return replies;
  } finally {
    window.clearTimeout(timer);
    session.close();
  }
}
