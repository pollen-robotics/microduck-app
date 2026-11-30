/**
 * The vet book: one duck's whole life, in numbers (`robot.vetbook`, API v42).
 *
 * Read once when the page opens, over Bluetooth — `btd` routes it because
 * the app is its obvious reader. Kept by `robotd` in `/var/lib/robot`, outside
 * every release, so an update keeps it and only a reflash starts a new one
 * (`duck_ipc_proto::vetbook`).
 *
 * **Loudest first.** What anybody would ask about a duck — how far it has
 * walked, how long it has been on, how often it fell — as big stickers; then
 * its records; then each joint, where a servo that keeps tripping stands out;
 * then the dated journal, newest first, which a note can be added to
 * (`robot.vetbookNote`: a line of text, dated by the robot, that moves
 * nothing).
 *
 * Everything in the book defaults to zero on the robot's side, so a field an
 * older `robotd` does not count reads as nothing rather than failing the page.
 */

import { useEffect, useState } from 'react';
import {
  robotGreeting,
  robotVetbook,
  robotVetbookNote,
  VETBOOK_SINCE,
  type MotorRecord,
  type Vetbook,
} from '../robot/api';
import ErrorNote from './ErrorNote';

/** How many journal lines show before "show all". */
const JOURNAL_SHORT = 8;

export default function VetBook() {
  const [book, setBook] = useState<Vetbook | null>(null);
  const [tooOld, setTooOld] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [writing, setWriting] = useState(false);
  const [allJournal, setAllJournal] = useState(false);

  async function read() {
    try {
      setBook(await robotVetbook());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    void (async () => {
      // The greeting says whether there is a book to ask for: a robot older
      // than v42 would answer "method not found", which is not a fault.
      try {
        const api = (await robotGreeting())?.api_version;
        if (api !== undefined && api < VETBOOK_SINCE) {
          setTooOld(true);
          return;
        }
      } catch {
        // Ask anyway; the answer will say.
      }
      await read();
    })();
  }, []);

  async function addNote() {
    const text = note.trim();
    if (!text) return;
    setWriting(true);
    try {
      await robotVetbookNote(text);
      setNote('');
      await read();
    } catch (e) {
      setError(String(e));
    } finally {
      setWriting(false);
    }
  }

  if (tooOld)
    return (
      <>
        <h1>Vet book</h1>
        <p className="sub">
          This duck's software is older than the vet book. Update it and it starts keeping one.
        </p>
      </>
    );

  if (!book)
    return (
      <>
        <h1>Vet book</h1>
        {error ? <ErrorNote text={error} /> : <p className="sub">Opening the book…</p>}
      </>
    );

  const { life } = book;
  const highs = life.highs ?? {};
  const stats: { what: string; value: string; accent: string }[] = [
    { what: 'walked', value: distance(life.distance_m), accent: 'var(--yellow)' },
    { what: 'switched on', value: duration(life.powered_s), accent: 'var(--cyan)' },
    { what: 'falls', value: count(life.falls), accent: 'var(--pink)' },
    { what: 'picked up', value: count(life.pickups), accent: 'var(--lilac)' },
    { what: 'wake-ups', value: count(life.wake_ups), accent: 'var(--orange)' },
    { what: 'pets', value: count(life.pets), accent: 'var(--yellow)' },
  ];
  const records = [
    { what: 'Top speed', value: highs.top_speed_mps, show: (v: number) => `${(v * 3.6).toFixed(1)} km/h` },
    { what: 'Longest walk without a fall', value: highs.walk_streak_m, show: distance },
    { what: 'Steepest tilt it came back from', value: highs.tilt_survived_deg, show: (v: number) => `${Math.round(v)}°` },
    { what: 'Fastest spin', value: highs.spin_dps, show: (v: number) => `${Math.round(v)}°/s` },
    { what: 'Longest on one charge', value: highs.on_one_charge_s, show: duration },
    { what: 'Hottest motor', value: life.hottest_motor_c || undefined, show: (v: number) => `${Math.round(v)} °C` },
  ].filter((r) => typeof r.value === 'number' && r.value > 0);
  const journal = [...book.events].reverse();
  const shown = allJournal ? journal : journal.slice(0, JOURNAL_SHORT);

  return (
    <div className="vetbook">
      <h1>Vet book</h1>
      <p className="sub">
        Kept since {day(book.opened)} · {count(life.boots)} boots · {count(life.updates)} updates
      </p>

      <div className="vet-stats">
        {stats.map((s) => (
          <div key={s.what} className="vet-stat" style={{ '--accent': s.accent } as React.CSSProperties}>
            <span className="vet-value">{s.value}</span>
            <span className="vet-what">{s.what}</span>
          </div>
        ))}
      </div>

      {records.length > 0 && (
        <>
          <h2>Records</h2>
          <ul className="vet-list">
            {records.map((r) => (
              <li key={r.what}>
                <span>{r.what}</span>
                <strong>{r.show(r.value!)}</strong>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Joints</h2>
      <ul className="vet-joints">
        {book.motors.map((m) => (
          <Joint key={m.id} motor={m} />
        ))}
      </ul>

      <h2>Journal</h2>
      <div className="vet-note">
        <input
          type="text"
          value={note}
          maxLength={200}
          placeholder="Add a note — “new feet”"
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void addNote()}
        />
        <button className="secondary" disabled={writing || !note.trim()} onClick={() => void addNote()}>
          {writing ? '…' : 'Add'}
        </button>
      </div>
      {error && <ErrorNote text={error} />}
      <ol className="vet-journal">
        {shown.map((e, i) => (
          <li key={`${e.at}-${i}`} className={`vet-event ${e.kind}`}>
            <span className="vet-event-kind">{KIND_WORDS[e.kind] ?? e.kind}</span>
            <span className="vet-event-text">{e.text}</span>
            <span className="vet-event-at">{day(e.at)}</span>
          </li>
        ))}
      </ol>
      {journal.length > JOURNAL_SHORT && (
        <button className="quiet" onClick={() => setAllJournal((a) => !a)}>
          {allJournal ? 'Show fewer' : `Show all ${journal.length}`}
        </button>
      )}
    </div>
  );
}

const KIND_WORDS: Record<string, string> = {
  opened: 'Born',
  update: 'Update',
  swap: 'New servo',
  note: 'Note',
  charge: 'Charged',
  policy: 'Gait',
};

/** One joint: how far it has turned, how hot it got, and whether it trips. */
function Joint({ motor }: { motor: MotorRecord }) {
  const trips = Object.values(motor.wear.trips ?? {}).reduce((a, b) => a + b, 0);
  const turns = motor.wear.travel_rad / (2 * Math.PI);
  const swaps = motor.retired?.length ?? 0;
  return (
    <li className={`vet-joint${trips > 0 ? ' trips' : ''}`}>
      <span className="vet-joint-name">{jointName(motor.joint)}</span>
      <span className="vet-joint-facts">
        {count(Math.round(turns))} turns · {Math.round(motor.wear.hottest_c)} °C max
        {swaps > 0 && ` · replaced ${swaps}×`}
      </span>
      {trips > 0 && <span className="vet-joint-trips">{trips} trip{trips > 1 ? 's' : ''}</span>}
    </li>
  );
}

/** `left_hip_pitch` → "Left hip pitch". */
function jointName(joint: string): string {
  const words = joint.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function count(n: number): string {
  return Math.round(n || 0).toLocaleString('en');
}

function distance(m: number): string {
  if (!m) return '0 m';
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function duration(s: number): string {
  if (!s) return '0 min';
  const h = s / 3600;
  if (h >= 48) return `${Math.round(h / 24)} days`;
  if (h >= 1) return `${h.toFixed(h < 10 ? 1 : 0)} h`;
  return `${Math.round(s / 60)} min`;
}

/** A Unix time as a day; the board has no clock of its own, so nothing finer. */
function day(at: number): string {
  if (!at) return '—';
  return new Date(at * 1000).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
}
