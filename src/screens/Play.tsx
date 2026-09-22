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
  rebootMotors,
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
import { howLong, isAMove, notAMove, readHub, type Policy } from '../robot/hub';
import { describe, destinyOf, suggestName } from '../robot/policy';
import { settle as until } from '../robot/settle';

export default function Play() {
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [skills, setSkills] = useState<Skills | null>(null);
  /** What the Hub has, read from the phone. Null until asked. */
  const [catalogue, setCatalogue] = useState<Policy[] | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  /** What the *duck's* own search answered, which is only used when this phone
   *  could not reach the Hub itself. */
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
  /** The servo reboot has been asked for and is waiting on a yes. Its own
   *  state rather than a `confirm()`, which is a system dialog over the robot
   *  the person has to be looking at while they answer it. */
  const [rebooting, setRebooting] = useState(false);
  /** What the robot said about the servos, in its words. */
  const [servos, setServos] = useState<string | null>(null);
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

  /** Re-read until the robot has actually done it. `robot/settle.ts` has the
   *  reasoning; here it reads both tables, because adding a move changes one
   *  and putting a gait in a slot changes the other.
   *
   *  It stops early on `change_error`, which is the daemon saying the reload
   *  failed — a true answer, and the one worth not waiting four seconds for. */
  async function settle(done: (p: Policies, s: Skills) => boolean) {
    setBusy('waiting on the robot');
    try {
      await until(
        async () => [await robotPolicies(), await robotSkills()] as const,
        ([now, table]) => {
          setPolicies(now);
          setSkills(table);
          return done(now, table) || now.change_error != null;
        },
      );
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

  /** Reboot the servos, which is what makes [`standUp`] able to work.
   *
   * **The robot is limp when this returns, and that is not what the reply
   * says.** `accepted` means `robotd` took the intent, not that the servos are
   * back — torque comes off every joint before the bus is cycled and is still
   * off when they return. So the note the screen leaves behind says to stand
   * it up again, which is the button directly above.
   *
   * `robot.policies` is re-read afterwards because `homed` has just gone
   * false: the robot that was up is now on the floor, and the line under the
   * moves is describing a robot from before that.
   */
  async function rebootServos() {
    setRebooting(false);
    setBusy('rebooting');
    setError(null);
    try {
      const reply = await rebootMotors();
      setServos(
        reply.reason ??
          (reply.accepted
            ? 'servos rebooted — they are limp, so stand it up again'
            : 'the robot refused it'),
      );
      setPolicies(await robotPolicies());
    } catch (e) {
      // A robot whose `btd` predates the route refuses by name — "not
      // available over Bluetooth" — and that sentence is more use than
      // anything this screen could write over it.
      setError(String(e));
      setServos(null);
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

  /** Read the catalogue. Cheap to repeat and worth repeating: somebody
   *  publishes a duck move most days. */
  async function browse() {
    setBusy('reading the hub');
    setTrouble(null);
    try {
      const { policies, trouble: why } = await readHub();
      setCatalogue(policies);
      setTrouble(why);
    } finally {
      setBusy(null);
    }
  }

  /** Download one, and ask what to do with it. */
  async function choose(id: string, file?: string | null) {
    const f = await run(file ? `${id}#${file}` : id, () =>
      policyFetch(id, undefined, file ?? undefined),
    );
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

  // The catalogue in two halves: what to press, and what to explain. The rule
  // is `hub.ts`'s, and it is the same one `destinyOf` applies to the file the
  // robot actually downloaded — applied one step earlier here so that nobody
  // is invited to press something that is going to be turned down.
  const offer = catalogue?.filter(isAMove) ?? [];
  const aside = catalogue?.filter((p) => !isAMove(p)) ?? [];
  /** Which of them this duck already has, by the file it runs. */
  const mine = new Set(
    (skills?.skills ?? [])
      .map((k) => k.path)
      .filter((path): path is string => typeof path === 'string')
      // `<library>/<org>/<name>/<revision>/<file>` — the two above the revision
      // are the repo, which is what a card is keyed by.
      .map((path) => path.split('/').filter(Boolean).slice(-4, -2).join('/')),
  );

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
  // **The catalogue, not a search box.** It used to be `policy.search` through
  // the robot, which answers with an id, an origin and a like count — enough
  // to fetch one and nothing like enough to choose one. So a screen for
  // finding a new move was a list of strings like
  // `Histochemichael/microduck-electric-slide-policy`, and the only way to
  // learn what that was, was to download it.
  //
  // `robot/hub.ts` reads the same catalogue the policy playground shows, from
  // the phone rather than through the robot, and for the reason stated there:
  // the description and the clip are in the repo, and the robot would have to
  // pull each manifest over its own network and push it back across a
  // 512-byte MTU to relay them. **The download is still the robot's** —
  // `policy.fetch` is what checks a manifest against the robot that is going
  // to run it, and that is the check that matters.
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
          Everything on the Hub published for a microduck. Tap one and the duck
          downloads it — it checks the file against itself before it will run
          it, and again before it loads.
        </p>

        {busy === 'reading the hub' && <p className="sub">asking the Hub…</p>}
        {trouble && <p className="error">{trouble}</p>}
        {trouble && (
          <>
            <button disabled={!!busy} onClick={() => void browse()}>
              Try the Hub again
            </button>
            {/* **The way this screen used to work, kept as the way out.** A
                phone with no network cannot read the catalogue, and a duck on
                wifi can still search the Hub itself — a bare list of ids, but
                a bare list beats none. */}
            <button
              className="quiet"
              disabled={!!busy}
              onClick={() =>
                void run('searching', () => policySearch('microduck')).then(
                  (r) => r && setHits(r.models),
                )
              }
            >
              {busy === 'searching' ? 'asking the duck…' : 'Ask the duck to search instead'}
            </button>
          </>
        )}

        <div ref={stage}>
          {error && <p className="error">{error}</p>}

          {/* The panel the tap leads to stands where the list stood, for the
              reason it has to: a catalogue is longer than a phone, and a
              question appended under it is a question nobody sees. */}
          {fetched ? (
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

              {destiny?.as === 'gait' && (
                <>
                  <p className="row-sub">{destiny.why}</p>
                  <p className="row-sub">
                    Put it in a slot and it is what the robot walks with. That
                    sticks — it is what the robot boots into — and "gaits" under
                    set up puts it back.
                  </p>
                  <div className="slots">
                    {policies?.slots.map((k) => (
                      <button
                        key={k.slot}
                        disabled={!!busy}
                        onClick={() => void tryInSlot(k.slot, fetched.path)}
                      >
                        {busy === 'loading' ? '…' : `walk with it as ${k.slot}`}
                      </button>
                    ))}
                  </div>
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

                  <p className="row-sub">
                    Or use it as a gait, in place of one the robot walks with.
                    That sticks, and "gaits" under set up puts it back.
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
          ) : (
            <>
              {/* The ones worth pressing. */}
              {offer.map((policy) => (
                <article className="card" key={policy.key}>
                  {/* **The clip first, because it is the answer to the question
                      the card exists to ask.** A name and a sentence are a
                      guess at what a move looks like; five seconds of a duck
                      doing it is not. No autoplay and `preload="metadata"`:
                      a dozen clips playing at once is a screen fighting the
                      wifi somebody is also using to reach their duck. */}
                  {policy.video && (
                    <video
                      className="card-clip"
                      /* **`#t=0.1` is what makes the first frame appear.**
                         `preload="metadata"` fetches the duration and the
                         dimensions and, on iOS, paints nothing: WKWebView will
                         not decode a frame until the video is played or
                         seeked, so every card was a black rectangle with a
                         play button on it — which is exactly the "list of
                         opaque ids" problem again, one layer down.

                         A media fragment is a seek, and a seek forces one
                         frame to be decoded. It costs a range request rather
                         than the file: the Hub answers `206` with
                         `accept-ranges: bytes`, so this reads a few kilobytes
                         of a seven-megabyte clip. Playing it still starts a
                         tenth of a second in, which nobody can see. */
                      src={`${policy.video}#t=0.1`}
                      controls
                      muted
                      loop
                      playsInline
                      preload="metadata"
                    />
                  )}
                  <h3 className="card-name">{policy.name}</h3>
                  <p className="card-what">
                    {policy.description ?? 'Nobody wrote down what this one does.'}
                  </p>
                  <p className="card-facts">
                    <span className="chip">{howLong(policy)}</span>
                    {mine.has(policy.repo) && <span className="chip chip-live">✓ already added</span>}
                    {policy.likes > 0 && <span className="chip">{policy.likes} likes</span>}
                    {/* Labelled rather than hidden: the comparison is the
                        robot's to make, and excluding a `full_shell` policy
                        would be exactly wrong for somebody holding one. */}
                    {policy.forRobot && <span className="chip">for a {policy.forRobot}</span>}
                  </p>
                  <p className="card-who">
                    {policy.repo}
                    {policy.file && ` · ${policy.file}`}
                  </p>
                  <button
                    disabled={!!busy}
                    onClick={() => void choose(policy.repo, policy.file)}
                  >
                    {busy === policy.key ? 'downloading…' : `Get ${policy.name}`}
                  </button>
                </article>
              ))}

              {/* **Listed, explained, and not offered as something to press.**
                  The playground learned this the hard way: as a caution beside
                  a button it was a caution nobody read, which is a mislabel. */}
              {aside.length > 0 && (
                <>
                  <h2>part of how it gets around</h2>
                  <p className="sub">
                    These are on the Hub too, and they are not moves to ask for
                    — a gait it walks with, or something the duck drives itself.
                    "Gaits" under set up is where those go.
                  </p>
                  {aside.map((policy) => (
                    <article className="card card-aside" key={policy.key}>
                      <h3 className="card-name">{policy.name}</h3>
                      <p className="card-what">
                        {notAMove(policy) ??
                          'This one keeps going rather than finishing, so it is a gait rather than a move.'}
                      </p>
                      <p className="card-who">{policy.repo}</p>
                    </article>
                  ))}
                </>
              )}

              {/* What the duck's own search answers with, when the phone could
                  not read the catalogue: an id and a like count, nothing else. */}
              {hits !== null && (
                <ul className="rows">
                  {hits.map((hit) => (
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

              {catalogue !== null && catalogue.length === 0 && !trouble && (
                <p className="sub">The Hub has nothing published for a microduck.</p>
              )}
            </>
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

      {/* ── when standing up is not the problem ──────────────────────────────
          Under the button it exists to unblock, recessed, and behind a
          question. All three are the same argument.

          A servo that has latched an overload, an overheat or an electrical
          shock holds its own torque off until it is power-cycled. Nothing else
          this app sends clears it, so the duck stands up on the joints that
          still work, "stand it up" fails the same way every time it is
          pressed, and the only thing that said why was `robot.health`'s
          reason on another tab. This is the one button that changes that, and
          it belongs where the failure is met rather than where the fault is
          named.

          `btd` refused it until it was asked to think again, beside
          `robot.relax` — "a servo bus cycled while the robot is standing is
          the same fall by another route". True of the instruction, wrong about
          the situation: a latched servo is holding nothing already, so the
          call was refused exactly when the robot is on the floor with a dead
          joint and there is nothing left to fall. `relax` stays refused, and
          the asymmetry is the point.

          Which leaves the robot that *is* standing, and that hazard is real —
          torque comes off every joint before the bus is cycled. So this is
          small, it is not beside the two buttons that get pressed constantly,
          and it says the robot will drop before it asks. */}
      {rebooting ? (
        <div className="ask">
          <h2>reboot the servos?</h2>
          <p className="sub">
            Torque comes off every joint first, so <strong>it will drop</strong>{' '}
            — hold it, or put it down, before you say yes. The servos come back
            limp with any latched overload or overheat cleared, and "stand it
            up" is what brings it back from there.
          </p>
          <button className="danger" disabled={!!busy} onClick={() => void rebootServos()}>
            {busy === 'rebooting' ? 'rebooting…' : 'Reboot them'}
          </button>
          <button className="quiet" onClick={() => setRebooting(false)}>
            leave them alone
          </button>
        </div>
      ) : (
        <button
          className="quiet"
          disabled={!!busy || running !== null}
          onClick={() => {
            setServos(null);
            setRebooting(true);
          }}
        >
          Standing up keeps failing? Reboot the servos
        </button>
      )}
      {/* Kept after the question closes: a robot that has gone limp looks the
          same as one that was limp already, so the sentence is the only
          evidence the tap did anything. */}
      {servos && <p className="sub">The robot says: {servos}</p>}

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
          onClick={() => {
            setView('hub');
            if (catalogue === null) void browse();
          }}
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
