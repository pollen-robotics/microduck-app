/**
 * The screen the duck is for.
 *
 * **One thing to do here: press one.** A tile per move, the one that is
 * running is the stop, and the rest go flat while it does — the robot can only
 * be doing one thing, and a live tile beside a running one is a tile offering
 * a refusal.
 *
 * `btd/src/route.rs` is careful about why any of this is allowed over a radio,
 * and the reasoning is worth keeping next to the screen that acts on it: what
 * makes it survivable is unchanged — the manifest gate before the download,
 * the shape gate at load, the joint clamps, the fall reflex — so it was never
 * about danger. It was about who is *watching*, and ten metres of radio range
 * means whoever tapped it is looking at the robot.
 *
 * **The two buttons that gate everything are at the top, in the order they are
 * pressed.** Standing up and starting to drive used to live on the status
 * screen, two tabs from the moves they are a precondition for, so the first
 * experience of this app was a grid of buttons that all answered "the policy
 * is not driving". They are the same two presses the gamepad's Start makes in
 * sequence.
 *
 * **A downloaded policy is usually not a gait.** `docs/policy-manifest.md`
 * names the two shapes: a policy that ends itself with a constant command
 * *becomes a skill* — "every kick, the roulade, every community one-shot so
 * far" — while a slot is for a gait that holds until told otherwise. Offering
 * only `robot.loadPolicy` meant the way to try a bow was to evict the gait
 * sitting in `roulade`. `robot.setSkill` adds one instead, `robot.removeSkill`
 * takes it away, and `overridden` is what says which ones may go.
 *
 * **And nothing here may believe a change has happened because it was
 * accepted.** Both calls write config and then queue a reload for the control
 * loop, which republishes what is loaded once it has done it — a second or
 * two, and a walk home. A read taken straight after an accepted change
 * truthfully reports the state before it, which is exactly the "it said it
 * worked and nothing changed" this screen used to show. `settle` waits.
 */

import { useEffect, useRef, useState } from 'react';
import Teleop from './Teleop';
import {
  loadPolicy,
  policyFetch,
  policySearch,
  removeSkill,
  robotDo,
  robotEnable,
  robotInit,
  robotPolicies,
  robotSkills,
  setSkill,
  stopDriving,
  type Fetched,
  type Policies,
  type PolicyHit,
  type Skills,
} from '../robot/api';
import { describe, destinyOf, suggestName } from '../robot/policy';

export default function Play() {
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [skills, setSkills] = useState<Skills | null>(null);
  const [query, setQuery] = useState('microduck');
  const [hits, setHits] = useState<PolicyHit[] | null>(null);
  const [fetched, setFetched] = useState<Fetched | null>(null);
  /** What the policy being added will be called, and how long it runs when its
   *  manifest does not say. */
  const [naming, setNaming] = useState('');
  const [seconds, setSeconds] = useState('3');
  /** What the robot said about the policy in the panel. Its own state rather
   *  than `said`, which belongs beside the tiles: a refusal shown a screen
   *  away from the tap that earned it is no answer at all. */
  const [answer, setAnswer] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the robot said the last time driving was toggled — its words, since
   *  nothing here may hold a belief about whether the policy is driving. */
  const [driving, setDriving] = useState<string | null>(null);
  /** Which move the robot is in the middle of, so its tile can be the stop. */
  const [running, setRunning] = useState<string | null>(null);
  /** Seconds left of it, so the tile that is now a stop also says how long
   *  there is left to change your mind. Counted down here rather than read
   *  from the robot: `robot.do` accepts and returns, and the 50 Hz stream that
   *  knows exactly is the wrong thing to open over BLE for a number this
   *  small. */
  const [left, setLeft] = useState<number | null>(null);
  const [stopping, setStopping] = useState(false);
  const over = useRef<number | null>(null);
  const tick = useRef<number | null>(null);
  /** Which of the three things this tab is: the moves, the Hub, or driving. */
  const [view, setView] = useState<'moves' | 'hub' | 'drive'>('moves');
  /** The move whose × has been pressed, waiting on a yes. */
  const [dropping, setDropping] = useState<string | null>(null);
  /** The half of the Hub screen that answers a tap. What a search returns is
   *  longer than a phone, so whatever changed down there has to be brought to
   *  the person who tapped rather than left for them to find. */
  const stage = useRef<HTMLDivElement | null>(null);

  /** Re-read what the robot is running.
   *
   * **It does not clear the error.** Every one of these follows an action —
   * a load, a skill added, a move forgotten — and each of those clears the
   * error before it starts and sets one if it fails. Clearing it here as well
   * wiped the reason a hundredth of a second after it appeared, which is how a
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
   * It stops early on `change_error`, which is the daemon saying the reload
   * failed — a true answer, and the one worth not waiting six seconds for.
   */
  async function settle(done: (p: Policies, s: Skills) => boolean) {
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

  /** Mark a move as under way, and stop doing so when it should be over.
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
   * **Never disabled and never a toggle.** Everything else here goes grey
   * while a call is in flight, which is right for a button that starts
   * something and wrong for the one that ends it — the moment somebody wants
   * this is the moment the app is busiest. And it says `on: false` rather than
   * flipping, so pressing it just after a move finished cannot set the robot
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

  /** Ask for a move. The robot moves if it says yes. */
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
      // that is not running, or a move already under way. Worth showing as the
      // robot's own words rather than as an error.
      setSaid(reply.accepted ? `${name} — off it goes` : (reply.reason ?? `${name} was refused`));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Stand it up — **which is two different calls**.
   *
   * A duck on its feet comes up with `robot.init`. A duck in its seat is held
   * there by the `sit_toggle` latch, which the daemon drives itself, and
   * `init` argues with that rather than winning. `robot.policies` says which
   * case this is, so this chooses; a client that guessed would sit a standing
   * duck down every other press, which is what the protocol added `sitting`
   * to stop.
   */
  async function standUp() {
    setBusy('standing');
    setError(null);
    try {
      if (policies?.sitting === true) {
        await robotDo('sit_toggle');
      } else {
        await robotInit();
      }
      setPolicies(await robotPolicies());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Start the policy driving, or stop it again.
   *
   * **The way in, and deliberately not the way out.** It is the same toggle
   * the gamepad's Start is: a press means "the other one", which is what makes
   * it right for starting and wrong for ending something already under way.
   * [`stop`] is that. Nothing here decides which state it ended in — `padd`
   * keeps no belief about whether the policy is driving because one drifts
   * from the robot's the moment anything else moves it, and a phone has no
   * better claim to that belief than the pad does.
   */
  async function toggleDriving() {
    setBusy('toggling');
    setError(null);
    try {
      const reply = await robotEnable();
      setDriving(reply.reason ?? (reply.accepted ? 'toggled' : 'refused'));
      // Driving is what `homed` follows, so the note under the tiles is stale
      // the moment this returns. The robot walks home first, hence `settle`
      // rather than one read.
      await settle((now) => now.homed !== false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Bring whatever just changed on the Hub screen into view.
   *
   * A search fills more screen than a phone has, so the answer to a tap on a
   * result — the question on a hit, the reason on a failure — lands below the
   * fold, and the only thing the person watching sees is a row that goes quiet
   * for a second and comes back. That reads as nothing happened.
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
   * Nothing is evicted: the robot gains a name `robot.do` answers to, the
   * gaits it walks with are untouched, and the × on its tile takes it away.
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
      setView('moves');
    } catch (e) {
      setError(String(e));
      show();
    } finally {
      setBusy(null);
    }
  }

  /** Take one back out. Only offered on moves config added — the daemon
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
      setView('moves');
    } catch (e) {
      setError(String(e));
      show();
    } finally {
      setBusy(null);
    }
  }

  // What the policy in the panel is, decided once from its manifest rather
  // than asked of whoever downloaded it.
  const destiny = fetched && destinyOf(fetched);

  // ── driving it ─────────────────────────────────────────────────────────────
  //
  // Reached from a tile, because driving the duck is one more thing it can do
  // rather than a separate department. Mounted only while it is open: the
  // WebRTC session closes on unmount, so leaving this view ends the video and
  // the datachannel rather than leaving them running behind another screen.
  if (view === 'drive') {
    return (
      <>
        <button
          className="quiet back"
          onClick={() => {
            setView('moves');
            // Driving may have left the robot somewhere else — sitting, limp
            // after a fall, no longer homed — and the two buttons at the top
            // of the moves label themselves from that.
            void refresh();
          }}
        >
          ← moves
        </button>
        <Teleop />
      </>
    );
  }

  // ── finding one ────────────────────────────────────────────────────────────
  //
  // The Hub, opened by the `＋` tile. A screen of its own rather than a section
  // below the moves, because a search result list is longer than a phone and
  // the question it leads to — which slot, or what to call it — used to land
  // below the fold where nobody saw it.
  if (view === 'hub') {
    return (
      <>
        <button
          className="quiet back"
          onClick={() => {
            setView('moves');
            setFetched(null);
          }}
        >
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

        {/* **The question stands where the list stood.** A tap on a result
            downloads it and asks what it should become, and that question used
            to be appended under every other result the search returned —
            which on a phone is somewhere below the fold. The row went quiet
            for a second, came back, and nothing on the screen had changed: a
            download that worked was indistinguishable from a tap that did
            nothing. */}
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
                    Add it and it becomes another tile to press. Nothing the
                    robot walks with changes, and the × on its tile takes it
                    away again.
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
                    That sticks — it is what the robot boots into — and "gaits"
                    under set up puts it back.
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
  return (
    <>
      {/* **The two presses that gate the rest, in the order they are made.**
          The gamepad's Start does both in sequence; here they are two buttons
          of the same size, because standing up and starting to drive are two
          steps of one thing. Always offered, because nothing over this
          transport can tell whether they are needed: there is no field that
          says "the robot is limp", `enabled` is a bench setting from config,
          and `homed` goes false for a second whenever a policy reloads. */}
      <h2>get it going</h2>
      <button onClick={() => void standUp()} disabled={!!busy || running !== null}>
        {busy === 'standing'
          ? 'standing…'
          : policies?.sitting === true
            ? 'Get it up out of its seat'
            : 'Stand it up'}
      </button>
      <button onClick={() => void toggleDriving()} disabled={!!busy || running !== null}>
        {busy === 'toggling' ? 'asking…' : 'Start / stop driving'}
      </button>
      <p className="sub">
        {driving
          ? `The robot says: ${driving}`
          : 'It stands where it is, so give it room. Both are harmless if it is already up and driving — the same two presses as the pad’s Start.'}
      </p>
      {policies?.enabled === false && (
        <p className="sub">
          Policies are switched off in this robot's config, so nothing will
          drive it — that is a bench setting rather than a fault, and standing
          it up will not change it.
        </p>
      )}

      <h2>moves</h2>
      {/* **`homed` says something, and it is not "do not offer this".**
          `robot.do` is refused while the robot is on its way to its home pose,
          so gating the tiles on it looked right — but `homed` is
          `bringup == Ready`, which a robot that has never been stood up has
          never been. It is false from boot and false after a relax, not for a
          second but until somebody presses the button above. Gating on it gave
          a grid of dead tiles on exactly the robot that most needed pressing,
          and the only way out was to leave the screen and come back.

          So it is said and not enforced. The robot's own refusal is a sentence
          — "the policy is not driving", "still going to its home pose" — and
          both of those now have their fix two taps up the same screen, which a
          disabled tile does not. */}
      {policies?.homed === false ? (
        <p className="sub">
          Nothing is driving it yet, so a move would be refused — "stand it up"
          and "start driving" are what change that.
        </p>
      ) : (
        <p className="sub">
          It moves when you tap. Give it room, and put it somewhere it can fall
          without hitting anything.
        </p>
      )}

      <div className="tiles">
        {skills?.skills.map((k) => {
          const going = running === k.name;
          // **The question happens in the tile.** It was a panel under the
          // grid, which on a phone is under the fold: pressing × scrolled
          // nothing, changed nothing visible, and read as a dead button. The
          // tile that was asked about is the one place the answer cannot be
          // missed — the same reason the stop is the tile too.
          if (dropping === k.name) {
            return (
              <span className="tile-wrap" key={k.name}>
                <span className="tile asking">
                  <span className="what">forget {k.name}?</span>
                  <span className="how-long">
                    {k.path ? describe(k.path) : 'it can be added again'}
                  </span>
                  <button
                    className="mini bad"
                    disabled={!!busy}
                    onClick={() => void forget(k.name).then(() => setDropping(null))}
                  >
                    {busy === `forget ${k.name}` ? 'forgetting…' : 'forget it'}
                  </button>
                  <button className="mini" onClick={() => setDropping(null)}>
                    keep it
                  </button>
                </span>
              </span>
            );
          }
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
                disabled={going ? false : running !== null || !!busy}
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
                disabled={going ? false : running !== null || !!busy}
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

        {/* Driving is one more thing the duck does, so it is one more tile.
            It opens the video and the stick on their own screen. */}
        <button
          className="tile"
          disabled={running !== null || !!busy}
          onClick={() => setView('drive')}
        >
          <span className="what">drive it →</span>
          <span className="how-long">video and a stick</span>
        </button>

        <button
          className="tile plus"
          disabled={running !== null || !!busy}
          onClick={() => setView('hub')}
        >
          <span className="what">＋</span>
          <span className="how-long">a new move</span>
        </button>
      </div>

      {said && <p className="sub">{said}</p>}
      {error && <p className="error">{error}</p>}
    </>
  );
}
