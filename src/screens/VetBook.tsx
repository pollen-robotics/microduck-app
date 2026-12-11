/**
 * The vet book: one duck's whole life, in numbers (`robot.vetbook`, API v42),
 * and a way to show it off (`vetbook.share`, v43; DuckStagram, v45).
 *
 * Read when the page opens, over Bluetooth — `btd` routes it because the app
 * is its obvious reader. Kept by `robotd` in `/var/lib/robot`, outside every
 * release, so an update keeps it and only a reflash starts a new one
 * (`duck_ipc_proto::vetbook`).
 *
 * **The same book `robotctl vetbook` draws**, laid out for a phone: a patient
 * card on top — the duck, how long it has been in the book, the vet's
 * one-line opinion — then four tabs. *Life*: the big numbers, how its time
 * goes, its vitals and every milestone it counts. *Joints*: each servo, the
 * one worth a look first; a tap opens its story — trips by kind, the servos
 * it replaced and how long they lasted. *Records*: personal bests, by the
 * sensor that set them, which is what the shared card's badges are made of.
 * *Diary*: the dated journal, newest first, which a note can be added to
 * (`robot.vetbookNote`: a line of text, dated by the robot, that moves
 * nothing).
 *
 * **Sharing** is `updaterd`'s: it uploads the book to a public dataset on the
 * Hugging Face account the duck is signed in to, draws a card for it on the
 * vet book Space, and answers with the card's link. Each share asks whether
 * to list the duck in the Space's gallery, DuckStagram, where anybody can
 * find it and compare; the book is public either way, since the link needs
 * it. A duck that is not signed in is sent to sign in first rather than
 * failing on the robot.
 *
 * Everything in the book defaults to zero on the robot's side, so a field an
 * older `robotd` does not count reads as nothing rather than failing the page.
 */

import { useEffect, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  accountStatus,
  DUCKSTAGRAM_URL,
  robotGreeting,
  robotVetbook,
  robotVetbookNote,
  VET_FIRST_BOOK,
  VET_HOT_C,
  VETBOOK_LISTED_SINCE,
  VETBOOK_SHARE_SINCE,
  VETBOOK_SINCE,
  vetbookShare,
  vetOpenedAt,
  vetShareMayHaveLanded,
  type MotorRecord,
  type Vetbook,
  type VetbookShareResult,
  type Wear,
} from '../robot/api';
import ErrorNote from './ErrorNote';

/** How many diary lines show before "show all". */
const JOURNAL_SHORT = 12;

type Tab = 'life' | 'joints' | 'records' | 'diary';
const TABS: { key: Tab; label: string }[] = [
  { key: 'life', label: 'Life' },
  { key: 'joints', label: 'Joints' },
  { key: 'records', label: 'Records' },
  { key: 'diary', label: 'Diary' },
];

export default function VetBook({
  name,
  onAccount,
}: {
  /** The duck's name, for the title and the share question. */
  name: string;
  /** Where to sign the duck in to Hugging Face, which sharing needs. */
  onAccount: () => void;
}) {
  const [book, setBook] = useState<Vetbook | null>(null);
  const [api, setApi] = useState<number | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('life');
  const [sharing, setSharing] = useState(false);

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
        const version = (await robotGreeting())?.api_version;
        setApi(version);
        if (version !== undefined && version < VETBOOK_SINCE) return;
      } catch {
        // Ask anyway; the answer will say.
      }
      await read();
    })();
  }, []);

  if (api !== undefined && api < VETBOOK_SINCE)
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

  const canShare = api === undefined || api >= VETBOOK_SHARE_SINCE;

  return (
    <div className="vetbook">
      <PatientCard book={book} name={name} />

      {canShare && (
        <button className="vet-share-open" onClick={() => setSharing(true)}>
          Share on DuckStagram
        </button>
      )}

      <div className="vet-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={`vet-tab${tab === t.key ? ' on' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <ErrorNote text={error} />}

      {tab === 'life' && <Life book={book} />}
      {tab === 'joints' && <Joints motors={book.motors} />}
      {tab === 'records' && <Records book={book} />}
      {tab === 'diary' && <Diary book={book} onWritten={read} />}

      {sharing && (
        <ShareSheet
          name={name}
          canList={api === undefined || api >= VETBOOK_LISTED_SINCE}
          onAccount={onAccount}
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}

// ── the patient card ─────────────────────────────────────────────────────────

/** The few lines a vet would read first. */
function PatientCard({ book, name }: { book: Vetbook; name: string }) {
  const { life } = book;
  // Null: opened on an unset clock, and nothing real dated since — so, today.
  const opened = vetOpenedAt(book) ?? Math.floor(Date.now() / 1000);
  const days = Math.max(0, Math.floor((Date.now() / 1000 - opened) / 86_400));
  const swaps = book.motors.reduce((n, m) => n + (m.retired?.length ?? 0), 0);
  const favourite = Object.entries(life.skills ?? {}).sort((a, b) => b[1] - a[1])[0];
  const { text, tone } = verdict(book);
  return (
    <header className="vet-card">
      <h1>{name ? `${name}'s vet book` : 'Vet book'}</h1>
      <p className="sub">
        Opened {day(opened)} · {count(days)} day{days === 1 ? '' : 's'} in the book
        {book.last_version ? ` · on ${book.last_version}` : ''}
      </p>
      <p className={`vet-verdict tone-${tone}`}>
        <span className="vet-verdict-label">Vet says</span> {text}
      </p>
      <p className="vet-card-facts">
        {count(life.boots)} boots · {count(life.updates)} updates · {count(swaps)} servo
        {swaps === 1 ? '' : 's'} replaced
        {favourite && favourite[1] > 0 && (
          <>
            {' '}
            · favourite trick <strong>{favourite[0]}</strong> ×{count(favourite[1])}
          </>
        )}
      </p>
    </header>
  );
}

/** The vet's one-line opinion — the same as `robotctl vetbook`'s. */
function verdict(book: Vetbook): { text: string; tone: 'ok' | 'warn' | 'bad' } {
  const tripped = book.motors.filter((m) => trips(m.wear) > 0).map((m) => jointName(m.joint));
  const hot = book.motors.filter((m) => m.wear.hot_s > 600).length;
  const { life } = book;
  if (tripped.length > 0) {
    const named =
      tripped.length <= 3
        ? tripped.join(', ')
        : `${tripped.slice(0, 2).join(', ')} and ${tripped.length - 2} more`;
    return { text: `check-up advised — tripped: ${named}`, tone: 'bad' };
  }
  if (hot > 0)
    return {
      text: `${hot} servo${hot === 1 ? '' : 's'} running warm — give it a rest now and then`,
      tone: 'warn',
    };
  if (life.powered_s < 3600) return { text: 'a brand new duckling 🐣', tone: 'ok' };
  if (life.falls > (life.walking_s ?? 0) / 60) return { text: 'healthy, if a little clumsy', tone: 'ok' };
  return { text: 'healthy as a duck ✿', tone: 'ok' };
}

// ── life ─────────────────────────────────────────────────────────────────────

function Life({ book }: { book: Vetbook }) {
  const { life } = book;
  const stats: { what: string; value: string; accent: string }[] = [
    { what: 'walked', value: distance(life.distance_m), accent: 'var(--yellow)' },
    { what: 'switched on', value: duration(life.powered_s), accent: 'var(--cyan)' },
    { what: 'falls', value: count(life.falls), accent: 'var(--pink)' },
    { what: 'picked up', value: count(life.pickups), accent: 'var(--lilac)' },
    { what: 'wake-ups', value: count(life.wake_ups), accent: 'var(--orange)' },
    { what: 'pets', value: count(life.pets), accent: 'var(--yellow)' },
  ];

  // How the time goes: torque-on time split by posture, the rest of it
  // tricks and poses, and torque-off time as napping.
  const torqued = life.torqued_s ?? 0;
  const other = Math.max(0, torqued - life.walking_s - life.standing_s - life.sitting_s);
  const resting = Math.max(0, life.powered_s - torqued);
  const parts = [
    { what: 'Walking', s: life.walking_s, colour: 'var(--yellow)' },
    { what: 'Standing', s: life.standing_s, colour: 'var(--green)' },
    { what: 'Sitting', s: life.sitting_s, colour: 'var(--cyan)' },
    { what: 'Tricks & poses', s: other, colour: 'var(--lilac)' },
    { what: 'Napping (torque off)', s: resting, colour: 'var(--line)' },
  ];
  const total = parts.reduce((a, p) => a + (p.s || 0), 0);

  const hotMotor = [...book.motors].sort((a, b) => b.wear.hottest_c - a.wear.hottest_c)[0];
  const allTrips = book.motors.reduce(
    (n, m) => n + trips(m.wear) + (m.retired ?? []).reduce((r, x) => r + trips(x.wear), 0),
    0,
  );
  const swaps = book.motors.reduce((n, m) => n + (m.retired?.length ?? 0), 0);
  const perHour = (n: number) =>
    life.powered_s > 60 ? `${((n || 0) / (life.powered_s / 3600)).toFixed(1)}/h` : '—';
  const vitals: { what: string; value: string; tone?: string }[] = [
    {
      what: 'Hottest servo',
      value: `${Math.round(life.hottest_motor_c || 0)} °C${
        hotMotor && hotMotor.wear.hottest_c > 0 ? ` (${jointName(hotMotor.joint)})` : ''
      }`,
      tone: tempTone(life.hottest_motor_c),
    },
    { what: 'Hottest board', value: `${Math.round(life.hottest_cpu_c || 0)} °C`, tone: tempTone(life.hottest_cpu_c - 15) },
    {
      what: 'Battery seen',
      value: life.lowest_volts > 0 ? `${life.lowest_volts.toFixed(2)} – ${life.highest_volts.toFixed(2)} V` : '—',
    },
    { what: 'Charges (guessed)', value: count(life.charges) },
    { what: 'Servo trips', value: count(allTrips), tone: allTrips > 0 ? 'bad' : 'ok' },
    { what: 'Servos replaced', value: count(swaps), tone: swaps > 0 ? 'warn' : 'ok' },
    { what: 'Bus drops', value: perHour(life.bus_drops) },
    { what: 'Late ticks', value: perHour(life.missed_ticks) },
    { what: 'Daemon starts', value: count(life.starts) },
  ];

  const milestones: { what: string; value: string; accent: string }[] = [
    // The stickers above have walked, falls, pickups, wake-ups and pets.
    { what: 'turns', value: count((life.turned_rad || 0) / (2 * Math.PI)), accent: 'var(--yellow)' },
    { what: 'soft landings', value: count(life.soft_landings), accent: 'var(--green)' },
    { what: 'ground picks', value: count(life.ground_picks), accent: 'var(--cyan)' },
    { what: 'sit-downs', value: count(life.sit_downs), accent: 'var(--cyan)' },
    { what: 'stand-ups', value: count(life.stand_ups), accent: 'var(--cyan)' },
    { what: 'songs', value: count(life.songs), accent: 'var(--lilac)' },
    { what: 'theremin', value: duration(life.theremin_s), accent: 'var(--lilac)' },
    { what: 'power-offs', value: count(life.power_offs), accent: 'var(--line)' },
    { what: 'servo reboots', value: count(life.motor_reboots), accent: 'var(--line)' },
    ...Object.entries(life.skills ?? {}).map(([skill, n]) => ({
      what: skill,
      value: count(n),
      accent: 'var(--orange)',
    })),
  ];

  return (
    <>
      <div className="vet-stats">
        {stats.map((s) => (
          <div key={s.what} className="vet-stat" style={{ '--accent': s.accent } as React.CSSProperties}>
            <span className="vet-value">{s.value}</span>
            <span className="vet-what">{s.what}</span>
          </div>
        ))}
      </div>

      <h2>How it spends its time</h2>
      <div className="vet-bar" aria-hidden>
        {total > 0 &&
          parts.map((p) =>
            p.s > 0 ? (
              <span key={p.what} style={{ flexGrow: p.s, background: p.colour }} />
            ) : null,
          )}
      </div>
      <ul className="vet-list">
        {parts.map((p) => (
          <li key={p.what}>
            <span>
              <i className="vet-swatch" style={{ background: p.colour }} />
              {p.what}
            </span>
            <strong>
              {duration(p.s)} <em>{percent(p.s, total)}</em>
            </strong>
          </li>
        ))}
        <li>
          <span>Held in hands · on the floor</span>
          <strong>
            {duration(life.in_hands_s)} · {duration(life.fallen_s)}
          </strong>
        </li>
      </ul>

      <h2>Vitals</h2>
      <ul className="vet-list">
        {vitals.map((v) => (
          <li key={v.what}>
            <span>{v.what}</span>
            <strong className={v.tone ? `tone-${v.tone}` : undefined}>{v.value}</strong>
          </li>
        ))}
      </ul>

      <h2>Milestones</h2>
      <div className="vet-tiles">
        {milestones.map((m) => (
          <div key={m.what} className="vet-tile" style={{ '--accent': m.accent } as React.CSSProperties}>
            <strong>{m.value}</strong>
            <span>{m.what}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// ── joints ───────────────────────────────────────────────────────────────────

function Joints({ motors }: { motors: MotorRecord[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const oldest = Math.max(1, ...motors.map((m) => m.wear.torqued_s));
  return (
    <>
      <p className="sub">The servos as they are now. Tap one for its story.</p>
      <ul className="vet-joints">
        {motors.map((m) => (
          <Joint
            key={m.id}
            motor={m}
            oldest={oldest}
            open={open === m.id}
            onToggle={() => setOpen((o) => (o === m.id ? null : m.id))}
          />
        ))}
      </ul>
    </>
  );
}

/** A servo's mood: tripped, run hot, or fine — `robotctl`'s three. */
function mood(m: MotorRecord): 'bad' | 'warn' | 'ok' {
  if (trips(m.wear) > 0) return 'bad';
  if (m.wear.hottest_c >= VET_HOT_C || m.wear.hot_s > 0) return 'warn';
  return 'ok';
}

/** One joint: its age, how far it has turned, how hot it got, whether it trips. */
function Joint({
  motor,
  oldest,
  open,
  onToggle,
}: {
  motor: MotorRecord;
  oldest: number;
  open: boolean;
  onToggle: () => void;
}) {
  const w = motor.wear;
  const tripped = trips(w);
  const turns = w.travel_rad / (2 * Math.PI);
  const retired = motor.retired ?? [];
  const tone = mood(motor);
  return (
    <li className={`vet-joint mood-${tone}${open ? ' open' : ''}`}>
      <button className="vet-joint-row" onClick={onToggle} aria-expanded={open}>
        <span className="vet-joint-name">
          <i className={`vet-dot mood-${tone}`} />
          {jointName(motor.joint)}
          <span className="vet-joint-id">id {motor.id}</span>
        </span>
        <span className="vet-joint-facts">
          {duration(w.torqued_s)} on · {count(turns)} turns · {Math.round(w.hottest_c)} °C max
          {retired.length > 0 && ` · replaced ${retired.length}×`}
        </span>
        <span className="vet-age" aria-hidden>
          <span style={{ width: `${Math.min(100, (w.torqued_s / oldest) * 100)}%` }} />
        </span>
        {tripped > 0 && (
          <span className="vet-joint-trips">
            {tripped} trip{tripped > 1 ? 's' : ''}
          </span>
        )}
      </button>
      {open && (
        <div className="vet-joint-detail">
          <ul className="vet-list">
            <li>
              <span>In since</span>
              <strong>{day(motor.installed)}</strong>
            </li>
            <li>
              <span>Identity</span>
              <strong>
                {motor.identity
                  ? `model ${motor.identity.model} · firmware v${motor.identity.firmware}`
                  : 'not read yet'}
              </strong>
            </li>
            <li>
              <span>Travel · work</span>
              <strong>
                {count(turns)} turns · {((w.charge_as || 0) / 3600).toFixed(1)} Ah
              </strong>
            </li>
            <li>
              <span>Time at {VET_HOT_C} °C or more</span>
              <strong>{w.hot_s > 0 ? `${Math.ceil(w.hot_s / 60)} min` : 'never'}</strong>
            </li>
          </ul>
          <div className="vet-trips">
            {(['overload', 'overheat', 'shock', 'encoder'] as const).map((k) => {
              const n = w.trips?.[k] ?? 0;
              return (
                <span key={k} className={`chip${n > 0 ? ' bad' : ''}`}>
                  {k} {n > 0 ? `⚡${n}` : '·'}
                </span>
              );
            })}
          </div>
          {retired.length === 0 ? (
            <p className="vet-original">The original servo — never replaced ✿</p>
          ) : (
            <>
              <p className="vet-original">
                {retired.length} servo{retired.length > 1 ? 's' : ''} before this one, lasting{' '}
                {retired.map((r) => duration(r.wear.torqued_s)).join(', ')} (mean{' '}
                {duration(retired.reduce((a, r) => a + r.wear.torqued_s, 0) / retired.length)})
              </p>
              <ul className="vet-list">
                {retired.map((r, i) => (
                  <li key={`${r.installed}-${i}`}>
                    <span>
                      {day(r.installed)} → {day(r.removed)}
                    </span>
                    <strong>
                      {duration(r.wear.torqued_s)} · {Math.round(r.wear.hottest_c)} °C
                      {trips(r.wear) > 0 && ` · ⚡${trips(r.wear)}`}
                    </strong>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </li>
  );
}

// ── records ──────────────────────────────────────────────────────────────────

/** Personal records, by the sensor that set them — `robotctl`'s Records tab,
 *  keys from `duck_ipc_proto::vetbook::key`. A line with nothing to say yet is
 *  left out, and so is a group with none. */
function Records({ book }: { book: Vetbook }) {
  const { life } = book;
  const t = (k: string) => life.tallies?.[k] ?? 0;
  const hi = (k: string) => life.highs?.[k] ?? 0;
  const lo = (k: string) => life.lows?.[k];
  const line = (what: string, value: number, show: (v: number) => string) =>
    value > 0 ? { what, value: show(value) } : null;
  const groups: { title: string; accent: string; lines: ({ what: string; value: string } | null)[] }[] = [
    {
      title: 'Body · IMU',
      accent: 'var(--cyan)',
      lines: [
        line('Fastest spin', hi('spin_dps'), (v) => `${Math.round(v)} °/s`),
        line('Steepest tilt survived', hi('tilt_survived_deg'), (v) => `${Math.round(v)}°`),
        line('Upside down', t('upside_down_s'), duration),
      ],
    },
    {
      title: 'Feet · odometry',
      accent: 'var(--yellow)',
      lines: [
        line('Top speed', hi('top_speed_mps'), (v) => `${(v * 3.6).toFixed(2)} km/h`),
        line('Longest walk without a fall', hi('walk_streak_m'), distance),
        line('Spins', (life.turned_rad || 0) / (2 * Math.PI), count),
      ],
    },
    {
      title: 'Servos',
      accent: 'var(--orange)',
      lines: [
        line('Peak current', hi('peak_current_a'), (v) => `${v.toFixed(2)} A`),
        line('Fastest joint', hi('joint_speed_dps'), (v) => `${Math.round(v)} °/s`),
        line('Gaits tried', t('gait_changes'), count),
        line('Hottest motor', life.hottest_motor_c, (v) => `${Math.round(v)} °C`),
      ],
    },
    {
      title: 'Voice, beak, light',
      accent: 'var(--pink)',
      lines: [
        line('Sounds played', t('sounds'), count),
        line('Beak flaps', t('beak_flaps'), count),
        line('Flashlight', t('flashlight_s'), (v) => `${duration(v)} · ${count(t('flashlight_on'))}× on`),
      ],
    },
    {
      title: 'Camera · depth',
      accent: 'var(--lilac)',
      lines: [
        line('Photos', t('photos'), count),
        line('Video streamed', t('video_s'), (v) => `${duration(v)} · ${count(t('remote_visits'))} visits`),
        line('New surface seen', t('surface_m2'), (v) => `${v.toFixed(1)} m²`),
        line('Nearest object', lo('closest_mm') ?? 0, (v) => `${Math.round(v)} mm`),
        line('Farthest seen', hi('farthest_mm'), (v) => `${Math.round(v)} mm`),
      ],
    },
    {
      title: 'Power · board',
      accent: 'var(--green)',
      lines: [
        line('Longest on one charge', hi('on_one_charge_s'), duration),
        line('Throttled', t('throttled_s'), duration),
        line('Hottest board', life.hottest_cpu_c, (v) => `${Math.round(v)} °C`),
      ],
    },
  ];
  const shown = groups
    .map((g) => ({ ...g, lines: g.lines.filter((l): l is { what: string; value: string } => l !== null) }))
    .filter((g) => g.lines.length > 0);
  if (shown.length === 0) return <p className="sub">No records yet. Take it for a walk.</p>;
  return (
    <div className="vet-records">
      {shown.map((g) => (
        <section key={g.title} className="vet-record" style={{ '--accent': g.accent } as React.CSSProperties}>
          <h3>{g.title}</h3>
          <ul className="vet-list">
            {g.lines.map((l) => (
              <li key={l.what}>
                <span>{l.what}</span>
                <strong>{l.value}</strong>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ── diary ────────────────────────────────────────────────────────────────────

const KIND_WORDS: Record<string, string> = {
  opened: 'Born',
  update: 'Update',
  swap: 'New servo',
  note: 'Note',
  charge: 'Charged',
  policy: 'Gait',
};

function Diary({ book, onWritten }: { book: Vetbook; onWritten: () => Promise<void> }) {
  const [note, setNote] = useState('');
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  async function addNote() {
    const text = note.trim();
    if (!text) return;
    setWriting(true);
    try {
      await robotVetbookNote(text);
      setNote('');
      setError(null);
      await onWritten();
    } catch (e) {
      setError(String(e));
    } finally {
      setWriting(false);
    }
  }

  const journal = [...book.events].reverse();
  const shown = all ? journal : journal.slice(0, JOURNAL_SHORT);
  return (
    <>
      <div className="vet-note">
        <input
          type="text"
          value={note}
          maxLength={200}
          placeholder="Dear diary… “new feet”"
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void addNote()}
        />
        <button className="secondary" disabled={writing || !note.trim()} onClick={() => void addNote()}>
          {writing ? '…' : 'Add'}
        </button>
      </div>
      {error && <ErrorNote text={error} />}
      {journal.length === 0 && <p className="sub">Nothing written yet.</p>}
      <ol className="vet-journal">
        {shown.map((e, i) => (
          <li key={`${e.at}-${i}`} className={`vet-event ${e.kind}`}>
            <span className="vet-event-kind">{KIND_WORDS[e.kind] ?? e.kind}</span>
            <span className="vet-event-text">{e.text}</span>
            <span className="vet-event-at">{stamp(e.at)}</span>
          </li>
        ))}
      </ol>
      {journal.length > JOURNAL_SHORT && (
        <button className="quiet" onClick={() => setAll((a) => !a)}>
          {all ? 'Show fewer' : `Show all ${journal.length}`}
        </button>
      )}
    </>
  );
}

// ── sharing ──────────────────────────────────────────────────────────────────

type ShareStep =
  | { at: 'checking' }
  | { at: 'signin' }
  | { at: 'asking'; user: string }
  | { at: 'working'; user: string; listed: boolean }
  | { at: 'done'; shared: VetbookShareResult }
  | { at: 'failed'; why: string };

/** Over the page: is the duck signed in, list it or not, then the card. */
function ShareSheet({
  name,
  canList,
  onAccount,
  onClose,
}: {
  name: string;
  canList: boolean;
  onAccount: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<ShareStep>({ at: 'checking' });
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    accountStatus()
      .then((s) => {
        if (stopped) return;
        setStep(s.account ? { at: 'asking', user: s.account.username } : { at: 'signin' });
      })
      // The robot will say what is wrong when asked to share; do not guess.
      .catch(() => !stopped && setStep({ at: 'asking', user: '' }));
    return () => {
      stopped = true;
    };
  }, []);

  async function share(user: string, listed: boolean) {
    setStep({ at: 'working', user, listed });
    try {
      setStep({ at: 'done', shared: await vetbookShare(listed) });
    } catch (e) {
      setStep({ at: 'failed', why: String(e) });
    }
  }

  async function open(url: string) {
    setNote(null);
    try {
      await openUrl(url);
    } catch (e) {
      setNote(String(e));
    }
  }

  async function copy(url: string) {
    setNote(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setNote(url);
    }
  }

  async function post(shared: VetbookShareResult) {
    setNote(null);
    try {
      await navigator.share({ title: `${name || 'My duck'}'s vet book`, url: shared.url });
    } catch (e) {
      // Closing the share sheet is not a failure.
      if ((e as Error)?.name !== 'AbortError') await copy(shared.url);
    }
  }

  const duck = name || 'your duck';
  const busy = step.at === 'working' || step.at === 'checking';
  return (
    <>
      <div className="burst-veil" onClick={busy ? undefined : onClose} />
      <div className="vet-sheet" role="dialog" aria-label="Share the vet book">
        {step.at === 'checking' && <p className="sub">Checking which account {duck} is signed in to…</p>}

        {step.at === 'signin' && (
          <>
            <h2>Sign in first</h2>
            <p className="sub">
              The vet book is published on the Hugging Face account {duck} is signed in to, and it is not
              signed in to one yet.
            </p>
            <button
              onClick={() => {
                onClose();
                onAccount();
              }}
            >
              Sign in
            </button>
            <button className="quiet" onClick={onClose}>
              Not now
            </button>
          </>
        )}

        {step.at === 'asking' && (
          <>
            <h2>Put {duck} on DuckStagram?</h2>
            <p className="sub">
              Listed, anybody can find {duck} by name in the gallery and compare its stats with other ducks.
              Either way the book goes to a public dataset
              {step.user ? ` on ${step.user}'s Hugging Face account` : ''}, so the card's link works.
            </p>
            {canList ? (
              <button onClick={() => void share(step.user, true)}>List it on DuckStagram</button>
            ) : (
              <p className="sub">Update the duck to list it in the gallery; a link still works.</p>
            )}
            <button className="secondary" onClick={() => void share(step.user, false)}>
              Just make a link
            </button>
            <button className="quiet" onClick={onClose}>
              Cancel
            </button>
          </>
        )}

        {step.at === 'working' && (
          <>
            <h2>Sharing…</h2>
            <p className="sub">
              Publishing the vet book{step.user ? ` to ${step.user}'s Hugging Face` : ''} and drawing its
              card. This takes a few seconds.
            </p>
          </>
        )}

        {step.at === 'failed' && (
          <>
            <h2>Not shared</h2>
            <ErrorNote text={step.why} />
            {vetShareMayHaveLanded(step.why) && (
              <p className="sub">
                The book was sent, though: Hugging Face is sometimes slow to answer and saves it anyway. Check
                DuckStagram in a minute before sharing again.
              </p>
            )}
            <button className="quiet" onClick={onClose}>
              Close
            </button>
          </>
        )}

        {step.at === 'done' && (
          <>
            <h2>Shared ♡</h2>
            {step.shared.image && !step.shared.pending && (
              <img
                className="vet-share-card"
                src={step.shared.image}
                alt={`${duck}'s vet book card`}
                // The Space may still be drawing it; the link is what matters.
                onError={(e) => (e.currentTarget.style.display = 'none')}
              />
            )}
            <p className="sub">
              {step.shared.pending
                ? 'Hugging Face is still saving it: the card is live in a minute or two. '
                : ''}
              {step.shared.card ? `Drew the ${step.shared.card} card. ` : ''}
              {step.shared.listed
                ? `${duck} is listed on DuckStagram.`
                : 'Not in the gallery: only people with the link will find it.'}
            </p>
            {typeof navigator.share === 'function' ? (
              <button onClick={() => void post(step.shared)}>Share the link</button>
            ) : (
              <button onClick={() => void copy(step.shared.url)}>{copied ? 'Link copied' : 'Copy the link'}</button>
            )}
            <button className="secondary" onClick={() => void open(step.shared.url)}>
              Open the card
            </button>
            {step.shared.listed && (
              <button className="secondary" onClick={() => void open(DUCKSTAGRAM_URL)}>
                Open DuckStagram
              </button>
            )}
            {note && <p className="sub vet-share-url">{note}</p>}
            <button className="quiet" onClick={onClose}>
              Done
            </button>
          </>
        )}
      </div>
    </>
  );
}

// ── the pieces ───────────────────────────────────────────────────────────────

function trips(w: Wear): number {
  return Object.values(w.trips ?? {}).reduce((a, b) => a + (b || 0), 0);
}

/** `left_hip_pitch` → "Left hip pitch"; the mouth is a beak, because it is a duck. */
function jointName(joint: string): string {
  if (joint === 'mouth') return 'Beak';
  const words = joint.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function tempTone(c: number): string | undefined {
  if (!c || c <= 0) return undefined;
  if (c >= VET_HOT_C) return 'bad';
  if (c >= VET_HOT_C - 10) return 'warn';
  return 'ok';
}

function count(n: number): string {
  return Math.round(n || 0).toLocaleString('en');
}

function percent(part: number, total: number): string {
  return total > 0 ? `${Math.round(((part || 0) / total) * 100)}%` : '—';
}

function distance(m: number): string {
  if (!m) return '0 m';
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function duration(s: number): string {
  if (!s || s <= 0) return '0 min';
  if (s < 60) return `${Math.round(s)} s`;
  const h = s / 3600;
  if (h >= 48) return `${Math.round(h / 24)} days`;
  if (h >= 1) return `${h.toFixed(h < 10 ? 1 : 0)} h`;
  return `${Math.round(s / 60)} min`;
}

/** A Unix time as a day; one from an unset clock (before the vet book
 *  existed) is no date at all. */
function day(at: number): string {
  if (!at || at < VET_FIRST_BOOK) return '—';
  return new Date(at * 1000).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A Unix time as a day and a time, for the diary. */
function stamp(at: number): string {
  if (!at || at < VET_FIRST_BOOK) return 'before the clock was set';
  return new Date(at * 1000).toLocaleString('en', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
