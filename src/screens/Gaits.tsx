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
 */

import { useEffect, useState } from 'react';
import {
  loadPolicy,
  policyCheck,
  policyFetch,
  policyInstall,
  policySearch,
  resetAllPolicies,
  resetSlot,
  robotDo,
  robotPolicies,
  robotSkills,
  type Fetched,
  type Policies,
  type PolicyCheck,
  type PolicyHit,
  type Skills,
} from '../robot/api';

export default function Gaits() {
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [official, setOfficial] = useState<PolicyCheck | null>(null);
  const [query, setQuery] = useState('microduck');
  const [hits, setHits] = useState<PolicyHit[] | null>(null);
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const [skills, setSkills] = useState<Skills | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy('reading');
    setError(null);
    try {
      setPolicies(await robotPolicies());
      setSkills(await robotSkills());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Ask for a skill. The robot moves if it says yes. */
  async function ask(name: string) {
    setBusy(name);
    setError(null);
    setSaid(null);
    try {
      const answer = await robotDo(name);
      // `accepted: false` is an answer rather than a failure — a control loop
      // that is not running, or a skill already under way. Worth showing as
      // the robot's own words rather than as an error.
      setSaid(answer.accepted ? `${name} — off it goes` : (answer.reason ?? `${name} was refused`));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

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

  // Both lists: the editable table, and the ones the daemon drives itself.
  // A robot can do both and a client showing only the first hides half of it.
  const askable = [
    ...(skills?.skills.map((s) => s.name) ?? []),
    ...(skills?.built_in ?? []),
  ];

  return (
    <>
      <h2>ask it to do something</h2>
      {policies && !policies.enabled && (
        <p className="sub">
          The control loop is not running, so nothing will happen — the robot
          will say so rather than move.
        </p>
      )}
      <p className="sub">
        It moves when you tap. Give it room, and put it somewhere it can fall
        without hitting anything.
      </p>
      {/* **A refusal that expires on its own.** `robot.do` says no while the
          robot is on its way to its home pose, and from the wire that is
          `accepted: false` and a sentence — indistinguishable from "press
          Start", which stays true until somebody acts. `homed` is what the
          protocol added so a client can wait instead of retrying blindly
          through refusals that will never clear. */}
      {policies?.homed === false && (
        <p className="sub">
          It is still getting to its home pose, so a skill would be refused.
          A second, usually.
        </p>
      )}
      <div className="slots">
        {askable.map((name) => (
          <button
            key={name}
            disabled={!!busy || policies?.homed === false}
            onClick={() => void ask(name)}
          >
            {busy === name ? '…' : name}
          </button>
        ))}
      </div>
      {askable.length === 0 && skills && (
        <p className="sub">This robot has no skills configured.</p>
      )}
      {said && <p className="sub">{said}</p>}

      <h2>what it walks with</h2>
      {policies && (
        <p className="robot">
          <strong>{policies.mode}</strong>
          {!policies.enabled && ' · the control loop is not running'}
        </p>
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
                  : `${s.origin ?? 'unknown'} · ${s.path.split('/').pop()}`}
                {s.error && ` · ${s.error}`}
              </span>
            </span>
            {s.overridden && (
              <button
                className="quiet"
                disabled={!!busy}
                onClick={() => void run('resetting', () => resetSlot(s.slot)).then(refresh)}
              >
                put {s.slot} back
              </button>
            )}
          </li>
        ))}
      </ul>

      {policies?.slots.some((s) => s.overridden) && (
        <button
          className="quiet"
          disabled={!!busy}
          onClick={() => void run('resetting', resetAllPolicies).then(refresh)}
        >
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
        <button
          disabled={!!busy}
          onClick={() => void run('installing', () => policyInstall()).then(refresh)}
        >
          {busy === 'installing' ? 'installing…' : `Install ${official.available}`}
        </button>
      )}

      <h2>somebody else's</h2>
      <input
        value={query}
        placeholder="search the Hub"
        onChange={(e) => setQuery(e.target.value)}
      />
      <button
        disabled={!!busy || query.trim().length === 0}
        onClick={() =>
          void run('searching', () => policySearch(query.trim())).then((r) => r && setHits(r.models))
        }
      >
        {busy === 'searching' ? 'searching…' : 'Search'}
      </button>

      {error && <p className="error">{error}</p>}

      {hits?.length === 0 && <p className="sub">Nothing matched.</p>}
      <ul className="rows">
        {hits?.map((hit) => (
          <li key={hit.id}>
            <button
              className="row"
              disabled={!!busy}
              onClick={() =>
                void run('fetching', () => policyFetch(hit.id)).then((f) => f && setFetched(f))
              }
            >
              <span className="row-main">{hit.id}</span>
              <span className="row-sub">
                {hit.origin}
                {hit.likes !== null && ` · ${hit.likes} likes`}
                {hit.downloads !== null && ` · ${hit.downloads} downloads`}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {fetched && (
        <div className="ask">
          <h2>{fetched.name ?? fetched.repo}</h2>
          <p className="row-sub">
            {fetched.repo} at {fetched.revision}
            {fetched.commit && ` (${fetched.commit.slice(0, 8)})`} · {fetched.origin}
          </p>
          {fetched.description && <p className="row-sub">{fetched.description}</p>}
          <p className="row-sub">
            It is on the robot but not running. Choose a slot to try it in — if
            it will not load, the robot keeps the gait it already has, so the
            worst case is that nothing happens.
          </p>
          <div className="slots">
            {policies?.slots.map((s) => (
              <button
                key={s.slot}
                className="quiet"
                disabled={!!busy}
                onClick={() =>
                  void run('loading', () => loadPolicy(s.slot, fetched.path)).then(() => {
                    setFetched(null);
                    void refresh();
                  })
                }
              >
                try in {s.slot}
              </button>
            ))}
          </div>
          <p className="row-sub">
            This sticks: it is what the robot will boot into. "Put everything
            back" above undoes all of it in one go.
          </p>
          <button className="quiet" onClick={() => setFetched(null)}>
            Not now
          </button>
        </div>
      )}
    </>
  );
}
