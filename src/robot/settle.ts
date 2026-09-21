/**
 * Waiting for the robot to have actually done it.
 *
 * **An accepted call is not a change that has happened**, and this app has
 * been caught believing otherwise on four separate screens now. The shapes
 * differ and the mistake is the same one every time:
 *
 * - `robot.loadPolicy` writes the slot to config and *queues* the swap for the
 *   control loop, which republishes what is loaded once it has performed it.
 * - `robot.setSkill` accepts and triggers a reload, which walks the robot home
 *   before the new table is live.
 * - `update.rollback` and `update.select` restart the daemons — including the
 *   one serving this connection — and stream no progress at all, because
 *   `updater/src/engine.rs` says those paths never had a progress channel.
 *
 * In all three the reply arrives before the effect, so a read taken straight
 * afterwards truthfully reports the state *before* the change. Every time, the
 * symptom was identical and thoroughly misleading: the thing worked, the screen
 * said nothing had happened, and it came right only when the tab was switched —
 * because leaving a tab unmounts it and coming back reads again.
 *
 * So: read until the robot agrees, rather than once and hopefully.
 *
 * **A read that fails is not a failure.** Several of these calls restart `btd`
 * on the way through, so the link goes away in the middle of the very
 * operation being watched. The session reconnects and re-authenticates on its
 * own, so a throw here means "not yet", not "broken" — which is why they are
 * swallowed, and why nothing in here touches an error state.
 */

type Patience = {
  /** How many reads before giving up and leaving the screen as it is. */
  tries?: number;
  /** Milliseconds between them. */
  gap?: number;
};

/** Read until `seen` says the change has landed, or until patience runs out.
 *
 * `seen` does both jobs — it stores what came back and says whether that is
 * the answer — because every caller wants to show each reading as it arrives
 * rather than only the last one.
 */
export async function settle<T>(
  read: () => Promise<T>,
  seen: (now: T) => boolean,
  { tries = 10, gap = 400 }: Patience = {},
): Promise<void> {
  for (let n = 0; n < tries; n += 1) {
    if (n > 0) await new Promise((wake) => setTimeout(wake, gap));
    try {
      if (seen(await read())) return;
    } catch {
      // Not yet. See above: the link dropping is the middle of several of
      // these, not the end of them.
    }
  }
}
