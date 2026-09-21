/**
 * What the robot does with its body: the things you can ask it to do, and what
 * it walks with.
 *
 * `btd/src/route.rs` is careful about why this is allowed over a radio at all,
 * and the reasoning is worth keeping next to the screen that acts on it: what
 * makes it survivable is unchanged — the manifest gate before the download, the
 * shape gate at load, the joint clamps, the fall reflex — so it was never about
 * danger. It was about who is *watching*, and ten metres of radio range means
 * whoever tapped it is looking at the robot.
 *
 * **Two facts this screen owes the person tapping.**
 *
 * A load that fails keeps the controller that was running. The failure mode is
 * "nothing happened", not a gaitless robot on the floor — which is what makes
 * trying one a reasonable thing to offer rather than a dare.
 *
 * And it **persists**. `robotd` writes the slot into its config before it
 * queues the swap, so a gait chosen here is the gait the robot boots into.
 * That is deliberate, and it is why "put it all back" is a button rather than
 * a paragraph: the protocol spells dropping every override as one call with no
 * parameters, so the undo for an afternoon of experimenting is one tap.
 *
 * **A downloaded policy is usually not a gait, and this screen used to insist
 * it was.** `docs/policy-manifest.md` names the two shapes: a policy that ends
 * itself, with a constant command, *becomes a skill* — "every kick, the
 * roulade, every community one-shot so far" — while a slot is for a gait that
 * holds until told otherwise. Offering only `robot.loadPolicy` meant the way
 * to try a bow was to evict the gait sitting in `roulade`, which is
 * destructive, confusing and not what the policy is for. `robot.setSkill`
 * adds one instead, `robot.removeSkill` takes it away, and `overridden` on
 * each entry is what says which ones may go. So the list of things the robot
 * can do is something to collect rather than something to overwrite.
 *
 * **And nothing here may believe a change has happened because it was
 * accepted.** Both calls write config and then queue a reload for the control
 * loop, which republishes what is loaded once it has done it — a second or
 * two, and a walk home. A read taken straight after an accepted change
 * truthfully reports the state before it, which is exactly the "it said it
 * worked and nothing changed" this screen used to show. `settle` waits.
 */

import { useEffect, useRef, useState } from 'react';
import {
  loadPolicy,
  robotEnable,
  policyCheck,
  policyFetch,
  policyInstall,
  policySearch,
  removeSkill,
  resetAllPolicies,
  resetSlot,
  robotDo,
  robotPolicies,
  robotSkills,
  setSkill,
  stopDriving,
  type Fetched,
  type Installed,
  type Policies,
  type PolicyCheck,
  type PolicyHit,
  type Skills,
} from '../robot/api';

/** Where a downloaded policy belongs.
 *
 * **`docs/policy-manifest.md` decides this, and the app was not reading it.**
 * The two axes are `kind` — who ends the policy — and `command.encoding` —
 * what the daemon feeds it. A constant-command policy that ends itself is a
 * *skill*: it is added to the table, asked for by name, and it takes nothing
 * away. A `perpetual` one with no way back is a gait, and a gait is what a
 * slot is for. A `phase` or `posture_flag` policy is neither — the daemon
 * drives those itself, and each has exactly one slot built for it.
 *
 * Offering only the slot, as this screen did, made "try this bow" mean "evict
 * the roulade", which is both destructive and not what the policy is.
 */
type Destiny =
  | { as: 'skill'; seconds: number | null }
  | { as: 'driven'; slot: string; why: string };

function destinyOf(f: Fetched): Destiny {
  switch (f.encoding) {
    case 'phase':
      return {
        as: 'driven',
        slot: 'ground_pick',
        why: 'The robot has to drive this one through a cycle rather than hold a command, so it goes in the slot built for that.',
      };
    case 'posture_flag':
      return {
        as: 'driven',
        slot: 'sitstand',
        why: 'This one is a sit and a stand in one network, which the robot drives from its own flag, so it goes in the slot built for that.',
      };
    default:
      // A policy that ends itself brings its own length. One that holds until
      // told otherwise has none, so somebody has to choose — the manifest's
      // unwind is how long it needs to get back, not how long to run it.
      return { as: 'skill', seconds: f.duration_s ?? null };
  }
}

/** A name to ask for it by. The repo's, tidied into something `robot.do`
 *  answers to and a child would type — `RemiFabre/microduck-flamingo-cycle`
 *  becomes `flamingo_cycle`. Shown in a field, because the person adding it
 *  is the one who has to remember it. */
function suggestName(f: Fetched): string {
  const base = f.name ?? f.repo.split('/').pop() ?? 'policy';
  return (
    base
      .toLowerCase()
      .replace(/^microduck[-_]/, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'policy'
  );
}

/** Which policy this is, in words worth reading.
 *
 * **The filename does not identify anything.** A fetched policy lands at
 * `<library>/<org>/<name>/<revision>/<file>`, and every microduck policy repo
 * published so far ships one `policy.onnx` — so showing the basename labels
 * every community gait on the robot identically, which is how you end up
 * unable to tell which one is running.
 *
 * The directories above it are the identity, so those are what is shown. A
 * file named something other than `policy.onnx` is kept, because then it is
 * carrying information.
 */
function describe(path: string): string {
  const parts = path.split('/').filter(Boolean);
  const file = parts.pop() ?? path;
  const tail = parts.slice(-3).join('/');
  if (!tail) return file;
  return file === 'policy.onnx' ? tail : `${tail}/${file}`;
}

export default function Gaits() {
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [official, setOfficial] = useState<PolicyCheck | null>(null);
  const [query, setQuery] = useState('microduck');
  const [hits, setHits] = useState<PolicyHit[] | null>(null);
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const [installed, setInstalled] = useState<Installed | null>(null);
  /** What the policy being added will be called, and how long it runs when its
   *  manifest does not say. Both live here rather than in the panel so the
   *  panel stays a plain render of what has been decided. */
  const [naming, setNaming] = useState('');
  /** What the robot said about the policy in the panel. Its own state rather
   *  than `said`, which belongs beside the buttons in "what it can do": a
   *  refusal shown a section away from the tap that earned it is the same
   *  below-the-fold silence the panel itself was. */
  const [answer, setAnswer] = useState<string | null>(null);
  /** Which skill the robot is in the middle of, so the stop can name it. Kept
   *  by the clock rather than by the robot, because `robot.do` accepts and
   *  returns and the 50 Hz stream that knows when it is over is the wrong
   *  thing to open over BLE to answer a question this small. */
  const [running, setRunning] = useState<string | null>(null);
  /** Seconds left of it, so the tile that is now a stop also says how long
   *  there is left to change your mind. Counted down here rather than read
   *  from the robot: `robot.do` accepts and returns, and the 50 Hz stream that
   *  knows exactly is the wrong thing to open over BLE for a number this
   *  small. */
  const [left, setLeft] = useState<number | null>(null);
  const over = useRef<number | null>(null);
  const tick = useRef<number | null>(null);
  /** Which of the three things this tab is: the moves, the Hub, or the
   *  machinery. **Separate screens on purpose** — what is in which slot and
   *  whether the official set is current are questions somebody debugging the
   *  robot asks, and they were stacked in the same scroll as the buttons a
   *  child presses to make the duck hop. */
  const [view, setView] = useState<'moves' | 'setup'>('moves');
  const [browsing, setBrowsing] = useState(false);
  /** The move whose × has been pressed, waiting on a yes. */
  const [dropping, setDropping] = useState<string | null>(null);
  const [seconds, setSeconds] = useState('3');
  const [skills, setSkills] = useState<Skills | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the robot said the last time driving was toggled — its words, since
   *  nothing here may hold a belief about whether the policy is driving. */
  const [driving, setDriving] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  /** The half of "somebody else's" that answers a tap. What a search returns
   *  is longer than a phone, so whatever changed down there has to be brought
   *  to the person who tapped rather than left for them to find. */
  const stage = useRef<HTMLDivElement | null>(null);

  /** Re-read what the robot is running.
   *
   * **It does not clear the error.** Every one of these follows an action —
   * a load, an install, a slot put back — and each of those clears the error
   * before it starts and sets one if it fails. Clearing it here as well wiped
   * the reason a hundredth of a second after it appeared, which is how a
   * refused load came to look like a tap that did nothing at all.
   */
  async function refresh() {
    setBusy('reading');
    try {
      setPolicies(await robotPolicies());
      setSkills(await robotSkills());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Re-read until the robot has actually done it.
   *
   * **An accepted change has not happened yet**, and that is the whole reason
   * this exists. `robot.loadPolicy` writes the slot into config and *queues*
   * the swap; the control loop performs it, walks the robot home and then
   * republishes the slots. `robot.setSkill` is the same shape — it accepts and
   * triggers a reload. A read sent immediately afterwards honestly reports the
   * state before the change, so the screen that made it showed the old file
   * and looked like a tap that did nothing. It came right only when the app
   * was backgrounded and resumed, because that is when it read again.
   *
   * So the app waits for the robot rather than asking once and believing the
   * answer. It stops early on `change_error`, which is the daemon saying the
   * reload failed — a true answer, and the one worth not waiting six seconds
   * for.
   */
  async function settle(done: (p: Policies, s: Skills) => boolean) {
    // Not a word a skill could be called: `busy` doubles as the name of the
    // row that is working, and a skill named "waiting" would light up.
    setBusy('waiting on the robot');
    try {
      for (let tries = 0; tries < 10; tries += 1) {
        const [now, table] = [await robotPolicies(), await robotSkills()];
        setPolicies(now);
        setSkills(table);
        if (done(now, table) || now.change_error) return;
        await new Promise((wake) => setTimeout(wake, 400));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Mark a skill as under way, and stop doing so when it should be over.
   *
   * A little past its own length: the walk back to the home pose is part of
   * what somebody might want to interrupt, and a stop offered a second too
   * long costs nothing while a stop withdrawn a second too early is the
   * problem this is here to solve.
   */
  function underway(name: string, seconds: number | null | undefined) {
    const total = seconds ?? 5;
    done();
    setRunning(name);
    setLeft(total);
    tick.current = window.setInterval(
      () => setLeft((was) => (was === null ? null : Math.max(0, was - 0.5))),
      500,
    );
    over.current = window.setTimeout(done, (total + 1.5) * 1000);
  }

  /** It is over, as far as this screen knows. */
  function done() {
    if (over.current !== null) clearTimeout(over.current);
    if (tick.current !== null) clearInterval(tick.current);
    over.current = null;
    tick.current = null;
    setRunning(null);
    setLeft(null);
  }

  /** Stop it, now.
   *
   * **Never disabled and never a toggle.** Everything else on this screen goes
   * grey while a call is in flight, which is right for a button that starts
   * something and wrong for the one that ends it — the moment somebody wants
   * this is the moment the app is busiest. And it says `on: false` rather than
   * flipping, so pressing it just after a skill finished cannot set the robot
   * driving again.
   */
  async function stop() {
    // The clock stops now; the tile does not. It stays the stop, saying so,
    // until the robot has answered — a button that reverted the instant it was
    // pressed would leave somebody wondering whether the tap registered.
    if (over.current !== null) clearTimeout(over.current);
    if (tick.current !== null) clearInterval(tick.current);
    over.current = null;
    tick.current = null;
    setLeft(null);
    setStopping(true);
    setError(null);
    try {
      const reply = await stopDriving();
      setSaid(reply.reason ?? 'stopped');
    } catch (e) {
      setError(String(e));
    } finally {
      setStopping(false);
      setRunning(null);
    }
  }

  /** Ask for a skill. The robot moves if it says yes. */
  async function ask(name: string) {
    setBusy(name);
    setError(null);
    setSaid(null);
    try {
      const reply = await robotDo(name);
      if (reply.accepted) {
        underway(name, skills?.skills.find((k) => k.name === name)?.duration);
      }
      // `accepted: false` is an answer rather than a failure — a control loop
      // that is not running, or a skill already under way. Worth showing as
      // the robot's own words rather than as an error.
      setSaid(reply.accepted ? `${name} — off it goes` : (reply.reason ?? `${name} was refused`));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  // Leaving the screen must not leave a timer holding a reference to it.
  useEffect(
    () => () => {
      if (over.current !== null) clearTimeout(over.current);
      if (tick.current !== null) clearInterval(tick.current);
    },
    [],
  );

  async function run<T>(what: string, job: () => Promise<T>): Promise<T | null> {
    setBusy(what);
    setError(null);
    try {
      return await job();
    } catch (e) {
      setError(String(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  /** Bring whatever just changed in "somebody else's" into view.
   *
   * A Hub search fills more screen than a phone has, so the answer to a tap on
   * a result — the slot question on a hit, the reason on a failure — lands
   * below the fold, and the only thing the person watching sees is a row that
   * goes quiet for a second and comes back. That reads as nothing happened.
   */
  function show() {
    requestAnimationFrame(() =>
      stage.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
    );
  }

  /** Download one, and ask what to do with it. */
  async function choose(id: string) {
    const f = await run(id, () => policyFetch(id));
    if (f) {
      setFetched(f);
      setAnswer(null);
      setNaming(suggestName(f));
      setSeconds(String(f.duration_s ?? 3));
    }
    show();
  }

  /** Add it to what the robot can be asked to do.
   *
   * **The tap this screen was missing.** Nothing is evicted: the robot gains a
   * name `robot.do` answers to, the gaits it walks with are untouched, and
   * "forget it" in the list above takes it away again.
   */
  async function add(f: Fetched) {
    const name = naming.trim();
    const length = Number(seconds);
    if (!name) return setError('It needs a name — that is what you will tap.');
    if (!Number.isFinite(length) || length <= 0) {
      return setError('How many seconds should it run for?');
    }
    setBusy('adding');
    setError(null);
    setAnswer(null);
    try {
      const reply = await setSkill({
        name,
        path: f.path,
        duration: length,
        // Straight off the manifest `policy.fetch` already read. `idle` is the
        // twist that means "stop doing the thing", which is what the daemon
        // drives on the way back out of a policy that does not end itself.
        unwind: f.idle ?? undefined,
        unwind_s: f.unwind_s ?? undefined,
        chain: f.chain,
        action_scale: f.action_scale ?? undefined,
      });
      if (!reply.accepted) {
        // A refusal is the robot's words in a perfectly good reply, not a
        // failure: a duration it will not take, a name it drives itself.
        setAnswer(reply.reason ?? `${name} was refused`);
        show();
        return;
      }
      setFetched(null);
      await settle((_, table) => table.skills.some((k) => k.name === name));
    } catch (e) {
      setError(String(e));
      show();
    } finally {
      setBusy(null);
    }
  }

  /** Take one back out. Only offered on skills config added — the daemon
   *  refuses to remove what the release ships, and `overridden` says which. */
  async function forget(name: string) {
    setBusy(`forget ${name}`);
    setError(null);
    setSaid(null);
    try {
      const reply = await removeSkill(name);
      if (!reply.accepted) {
        setSaid(reply.reason ?? `${name} was not removed`);
        return;
      }
      await settle((_, table) => !table.skills.some((k) => k.name === name));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Put a downloaded policy in a slot.
   *
   * **The question stays up when the load is refused**, because then it is
   * still a question: the reason belongs beside the thing it is about, and the
   * other slots are still worth trying. Only a load that took has been
   * answered, and only that closes it.
   */
  async function tryInSlot(slot: string, path: string) {
    setBusy('loading');
    setError(null);
    setAnswer(null);
    try {
      const reply = await loadPolicy(slot, path);
      if (!reply.accepted) {
        setAnswer(reply.reason ?? `${slot} was refused`);
        show();
        return;
      }
      setFetched(null);
      await settle((now) => now.slots.some((k) => k.slot === slot && k.path === path));
    } catch (e) {
      setError(String(e));
      show();
    } finally {
      setBusy(null);
    }
  }

  /** Install the official set, then ask again what is installed.
   *
   * The check that produced the button is stale the moment the install
   * succeeds, and a button still offering to install the version the robot now
   * has is indistinguishable from one that did nothing.
   */
  async function installOfficial() {
    const done = await run('installing', () => policyInstall());
    if (!done) return;
    setInstalled(done);
    const again = await run('checking', policyCheck);
    if (again) setOfficial(again);
    await refresh();
  }

  // What the policy in the panel is, decided once from its manifest rather
  // than asked of whoever downloaded it.
  const destiny = fetched && destinyOf(fetched);

  /** Put one slot back to the mode's default, or every one of them. */
  async function putBack(slot?: string) {
    setBusy('resetting');
    setError(null);
    setSaid(null);
    try {
      const reply = await (slot ? resetSlot(slot) : resetAllPolicies());
      if (!reply.accepted) {
        setSaid(reply.reason ?? 'the robot did not put it back');
        return;
      }
      await settle((now) =>
        slot
          ? !now.slots.some((k) => k.slot === slot && k.overridden)
          : !now.slots.some((k) => k.overridden),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Stop it driving, or start it again.
   *
   * **The toggle, and deliberately not the stop.** It is the same one the
   * gamepad's Start is and the same one the robot screen has: a press means
   * "the other one", which is what makes it right for starting and wrong for
   * ending something already under way. [`stop`] is that.
   *
   * Putting a slot back, by contrast, is a config change and takes a reload —
   * so this remains the quick way back from a gait that is not working.
   *
   * Not an emergency stop, and nothing here should imply it is: `robot.stop`
   * is refused over this transport because a stop button over a link that is
   * sometimes absent is worse than none — it *looks* like an e-stop. The
   * backstop is the robot's own deadman.
   */
  async function toggleDriving() {
    setBusy('toggling');
    setError(null);
    try {
      const reply = await robotEnable();
      setDriving(reply.reason ?? (reply.accepted ? 'toggled' : 'refused'));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }
  // ── the machinery ──────────────────────────────────────────────────────────
  //
  // **Behind a door, because it is not what this screen is for.** What is in
  // which slot, whether the official set has a newer version — those are
  // answers to questions somebody debugging the robot asks, and they were
  // stacked in the same scroll as the buttons a child presses to make the duck
  // hop. Mixing the two made a screen where nothing was obviously the point.
  if (view === 'setup') {
    return (
      <>
        <button className="quiet back" onClick={() => setView('moves')}>
          ← moves
        </button>

        <h2>what it walks with</h2>
        {policies && (
          <p className="robot">
            <strong>{policies.mode}</strong>
            {!policies.enabled && ' · the control loop is not running'}
          </p>
        )}
        {/* **A change the robot could not make.** A slot's own failure is on
            the slot; this is for the ones that name none — a reload, a
            whole-robot reset, and the reload adding or removing a skill
            triggers. The robot kept what it had throughout, so it is said
            rather than raised. */}
        {policies?.change_error && (
          <p className="sub">The last change did not take: {policies.change_error}</p>
        )}
        <ul className="rows">
          {policies?.slots.map((s) => (
            <li key={s.slot}>
              <span className="row">
                <span className="row-main">
                  {s.slot}
                  {s.overridden && <span className="tag"> changed</span>}
                </span>
                <span className="row-sub">
                  {/* An empty slot is a capability this robot does not have —
                      roller mode has no standing network — not a fault. */}
                  {s.path === null
                    ? 'not part of this mode'
                    : `${s.origin ?? 'unknown'} · ${describe(s.path)}`}
                  {s.error && ` · ${s.error}`}
                </span>
              </span>
              {s.overridden && (
                <button className="quiet" disabled={!!busy} onClick={() => void putBack(s.slot)}>
                  put {s.slot} back
                </button>
              )}
            </li>
          ))}
        </ul>

        {policies?.slots.some((s) => s.overridden) && (
          <button disabled={!!busy} onClick={() => void putBack()}>
            Put everything back
          </button>
        )}

        <h2>the official set</h2>
        <button
          disabled={!!busy}
          onClick={() => void run('checking', policyCheck).then((r) => r && setOfficial(r))}
        >
          {busy === 'checking' ? 'looking…' : 'Check for a newer set'}
        </button>
        {official && (
          <p className="sub">
            {official.unreachable
              ? `Could not reach the Hub: ${official.unreachable}`
              : official.available && official.available !== official.installed
                ? `${official.available} is out; this robot has ${official.installed ?? 'none'}.`
                : `Up to date on ${official.installed ?? 'none'}.`}
          </p>
        )}
        {official && !official.unreachable && official.available !== official.installed && (
          <button disabled={!!busy} onClick={() => void installOfficial()}>
            {busy === 'installing' ? 'installing…' : `Install ${official.available}`}
          </button>
        )}
        {/* **A set on disk is not a set the robot is walking with.** `reloaded`
            is the daemon saying whether `robotd` picked it up, and false means
            one restart behind — true, and not a failure, so it is said rather
            than raised as an error. */}
        {installed && (
          <p className="sub">
            {installed.reloaded
              ? `Installed ${installed.installed}.`
              : `Installed ${installed.installed}, but the robot is still walking with ${installed.previous ?? 'the set it had'} — it picks the new one up when it restarts.`}
          </p>
        )}

        {error && <p className="error">{error}</p>}
        {said && <p className="sub">{said}</p>}
      </>
    );
  }

  // ── finding one ────────────────────────────────────────────────────────────
  //
  // The Hub, opened by the `＋` tile and standing in place of the grid while it
  // is open. A full screen rather than a section below the moves, because a
  // search result list is longer than a phone and the question it leads to —
  // which slot, or what to call it — used to land below the fold where nobody
  // saw it.
  if (browsing) {
    return (
      <>
        <button className="quiet back" onClick={() => setBrowsing(false)}>
          ← moves
        </button>

        <h2>a new move</h2>
        <p className="sub">
          Anything on the Hub that was published for a microduck. It is checked
          against this robot before it downloads, and again before it runs.
        </p>
        <input
          value={query}
          placeholder="search the Hub"
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          disabled={!!busy || query.trim().length === 0}
          onClick={() =>
            void run('searching', () => policySearch(query.trim())).then(
              (r) => r && setHits(r.models),
            )
          }
        >
          {busy === 'searching' ? 'searching…' : 'Search'}
        </button>

        <div ref={stage}>
          {error && <p className="error">{error}</p>}

          {!fetched && hits?.length === 0 && <p className="sub">Nothing matched.</p>}
          {!fetched && (
            <ul className="rows">
              {hits?.map((hit) => (
                <li key={hit.id}>
                  <button className="row" disabled={!!busy} onClick={() => void choose(hit.id)}>
                    <span className="row-main">{hit.id}</span>
                    <span className="row-sub">
                      {busy === hit.id ? (
                        'downloading…'
                      ) : (
                        <>
                          {hit.origin}
                          {hit.likes !== null && ` · ${hit.likes} likes`}
                          {hit.downloads !== null && ` · ${hit.downloads} downloads`}
                        </>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {fetched && (
            <div className="ask">
              <h2>{fetched.name ?? fetched.repo}</h2>
              <p className="row-sub">
                {fetched.repo} at {fetched.revision}
                {fetched.commit && ` (${fetched.commit.slice(0, 8)})`} · {fetched.origin}
              </p>
              {fetched.description && <p className="row-sub">{fetched.description}</p>}

              {/* Where it belongs is the manifest's answer, not a question for
                  whoever downloaded it. `destinyOf` carries the reasoning. */}
              {destiny?.as === 'driven' && (
                <>
                  <p className="row-sub">{destiny.why}</p>
                  {policies?.slots.some((k) => k.slot === destiny.slot) ? (
                    <button
                      disabled={!!busy}
                      onClick={() => void tryInSlot(destiny.slot, fetched.path)}
                    >
                      {busy === 'loading' ? 'putting it in…' : `Put it in ${destiny.slot}`}
                    </button>
                  ) : (
                    <p className="row-sub">
                      This robot has no {destiny.slot} slot, so it has nowhere to go.
                    </p>
                  )}
                </>
              )}

              {destiny?.as === 'skill' && (
                <>
                  <p className="row-sub">
                    Add it and it becomes another tile to press. Nothing the robot
                    walks with changes, and the × on its tile takes it away again.
                  </p>
                  <input
                    value={naming}
                    placeholder="what to call it"
                    onChange={(e) => setNaming(e.target.value)}
                  />
                  {/* A policy that ends itself brought its own length; one that
                      holds until told otherwise has none, and something has to
                      choose. Shown either way, because a few seconds of a
                      policy nobody has seen yet is a decision worth being able
                      to make before the robot makes it. */}
                  <input
                    value={seconds}
                    inputMode="decimal"
                    placeholder="seconds"
                    onChange={(e) => setSeconds(e.target.value)}
                  />
                  <p className="row-sub">
                    {destiny.seconds === null
                      ? 'It does not say how long it runs, so this is how long the robot will hold it.'
                      : 'How long it runs, from the policy itself.'}
                  </p>
                  <button disabled={!!busy} onClick={() => void add(fetched)}>
                    {busy === 'adding' ? 'adding…' : `Add ${naming.trim() || 'it'}`}
                  </button>

                  {/* The other half, kept quiet. A gait is what a slot is for,
                      and this is the tap that used to be the only one on offer
                      — which is how trying a bow came to mean evicting the
                      roulade. It still persists, and it still says so. */}
                  <p className="row-sub">
                    Or use it as a gait, in place of one the robot walks with.
                    That sticks — it is what the robot boots into — and "gaits
                    and updates" puts it back.
                  </p>
                  <div className="slots">
                    {policies?.slots.map((k) => (
                      <button
                        key={k.slot}
                        className="quiet"
                        disabled={!!busy}
                        onClick={() => void tryInSlot(k.slot, fetched.path)}
                      >
                        {busy === 'loading' ? '…' : `use as ${k.slot}`}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {answer && <p className="row-sub">The robot says: {answer}</p>}

              <button className="quiet" onClick={() => setFetched(null)}>
                Not now
              </button>
            </div>
          )}
        </div>
      </>
    );
  }

  // ── the moves ──────────────────────────────────────────────────────────────
  //
  // **One thing to do here: press one.** A tile per move, the one that is
  // running is the stop, and the rest go flat while it does — the robot can
  // only be doing one thing, and offering the others is offering a refusal.
  return (
    <>
      <h2>moves</h2>
      {policies && !policies.enabled && (
        <p className="sub">
          The control loop is not running, so nothing will happen — the robot
          will say so rather than move.
        </p>
      )}
      {/* **A refusal that expires on its own.** `robot.do` says no while the
          robot is on its way to its home pose, and from the wire that is
          `accepted: false` and a sentence — indistinguishable from "press
          Start", which stays true until somebody acts. `homed` is what the
          protocol added so a client can wait instead of retrying blindly
          through refusals that will never clear. */}
      {policies?.homed === false ? (
        <p className="sub">It is getting to its home pose — a second, usually.</p>
      ) : (
        <p className="sub">
          It moves when you tap. Give it room, and put it somewhere it can fall
          without hitting anything.
        </p>
      )}

      <div className="tiles">
        {skills?.skills.map((k) => {
          const going = running === k.name;
          return (
            <span className="tile-wrap" key={k.name}>
              {/* Only on the ones config added, and only while nothing is
                  running: the daemon refuses to remove what the release ships,
                  and a × beside a stop is a × somebody presses by accident. */}
              {k.overridden && running === null && (
                <button className="drop" disabled={!!busy} onClick={() => setDropping(k.name)}>
                  ×
                </button>
              )}
              <button
                className={`tile${going ? ' going' : ''}`}
                disabled={going ? false : running !== null || !!busy || policies?.homed === false}
                onClick={() => void (going ? stop() : ask(k.name))}
              >
                <span className="what">{going ? '■ stop' : k.name}</span>
                <span className="how-long">
                  {going
                    ? stopping
                      ? 'stopping it…'
                      : `${k.name}${left !== null && left > 0 ? ` · ${Math.ceil(left)} s left` : ''}`
                    : busy === k.name
                      ? 'asking…'
                      : k.duration
                        ? `${k.duration} s`
                        : ''}
                </span>
              </button>
            </span>
          );
        })}

        {/* The ones the daemon drives itself. Not removable and not timed, but
            perfectly good things to ask for — a screen listing only the table
            would hide half of what the robot can do. */}
        {skills?.built_in.map((name) => {
          const going = running === name;
          return (
            <span className="tile-wrap" key={name}>
              <button
                className={`tile${going ? ' going' : ''}`}
                disabled={going ? false : running !== null || !!busy || policies?.homed === false}
                onClick={() => void (going ? stop() : ask(name))}
              >
                <span className="what">{going ? '■ stop' : name}</span>
                <span className="how-long">
                  {going
                    ? stopping
                      ? 'stopping it…'
                      : name
                    : busy === name
                      ? 'asking…'
                      : 'the robot’s own'}
                </span>
              </button>
            </span>
          );
        })}

        <button
          className="tile plus"
          disabled={running !== null || !!busy}
          onClick={() => setBrowsing(true)}
        >
          <span className="what">＋</span>
          <span className="how-long">a new move</span>
        </button>
      </div>

      {/* A question before it happens: a move forgotten by a mistap is a trip
          back to the Hub, and the name of the policy behind it is the thing
          worth reading before saying yes. */}
      {dropping && (
        <div className="ask">
          <p className="row-main">Forget {dropping}?</p>
          <p className="row-sub">
            {(() => {
              const path = skills?.skills.find((k) => k.name === dropping)?.path;
              return path ? describe(path) : 'It can be added again from the Hub.';
            })()}
          </p>
          <button
            disabled={!!busy}
            onClick={() =>
              void forget(dropping).then(() => setDropping(null))
            }
          >
            {busy === `forget ${dropping}` ? 'forgetting…' : 'Yes, forget it'}
          </button>
          <button className="quiet" onClick={() => setDropping(null)}>
            No, keep it
          </button>
        </div>
      )}

      {said && <p className="sub">{said}</p>}
      {error && <p className="error">{error}</p>}

      {/* **The way in, and deliberately not the way out.** This is the pad's
          Start: it hands the robot to the policy or takes it back, and which of
          the two depends on where the robot is now. The stop for a move is the
          move's own tile. */}
      <button disabled={!!busy || running !== null} onClick={() => void toggleDriving()}>
        {busy === 'toggling' ? 'asking…' : 'Start / stop driving'}
      </button>
      <p className="sub">
        {driving
          ? `The robot says: ${driving}`
          : 'Hands the robot to the policy, or takes it back and sends it to its home pose. Not an emergency stop — the robot’s own deadman is that, and it works whether or not this app is there.'}
      </p>

      <button className="quiet" onClick={() => setView('setup')}>
        gaits and updates ›
      </button>
    </>
  );
}
