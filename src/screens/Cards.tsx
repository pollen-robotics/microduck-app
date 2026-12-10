/**
 * NFC cards: read, write and set up cards with the duck's own head.
 *
 * **The duck is the writer.** Its reader sits in its head (`nfcd`), so a
 * card is flashed by touching it there — the phone only says what to write
 * (`nfc.write`), and needs no NFC of its own. The duck reads the card back
 * before answering, so "written" means the card already says it.
 *
 * **Three ways in**, from [`CardsHome`]:
 * - **Read** the text on a card — any text, not only the cards known here;
 * - **Write** any text, or one of the cards the duck acts on;
 * - **Set up the accessory cards**: the pack's five cards, in order — stick
 *   the stickers on, then one page per card that writes it, reads it back on
 *   its own, and ticks it green before Next.
 *
 * **A wait cannot be called off.** The duck keeps waiting for a card until its
 * time runs out, even with this screen closed, and writes whatever is touched
 * before then. So the wait is short, and the screen says how long is left.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  nfcHold,
  nfcRead,
  nfcWrite,
  robotDo,
  robotPolicies,
  startDriving,
  stopDriving,
  type NfcReadResult,
} from '../robot/api';
import ErrorNote from './ErrorNote';
import { MOCK_STEP } from '../devmock';
import { MODE_LOOK, type ModeKey } from './ModeTabs';
import { settle } from '../robot/settle';

/** How long the duck waits for a card. Short, because it cannot be cancelled. */
const WAIT_S = 30;
/** How long the read-back after a write waits: the card is still on the head. */
const VERIFY_S = 10;
/** On a setup page, how many waits in a row run out before the page stops
 *  asking: 4 × 30 s, two minutes of a card page that writes whatever touches. */
const SETUP_WAITS = 4;
/** A card already set up, still on the head: asked again this often, this many times. */
const LIFT_MS = 2500;
const LIFTS = 40;

import walkingImage from '../assets/cards/walking.jpg';
import rollerImage from '../assets/cards/roller-skating.jpg';
import soccerImage from '../assets/cards/soccer.jpg';
import laserImage from '../assets/cards/laser.jpg';
import autonomousImage from '../assets/cards/autonomous.jpg';
import walkingClip from '../assets/cards/on-head/card-walking.mp4';
import walkingPoster from '../assets/cards/on-head/card-walking.png';
import rollerClip from '../assets/cards/on-head/card-roller-skating.mp4';
import rollerPoster from '../assets/cards/on-head/card-roller-skating.png';
import soccerClip from '../assets/cards/on-head/card-soccer.mp4';
import soccerPoster from '../assets/cards/on-head/card-soccer.png';
import laserClip from '../assets/cards/on-head/card-laser-tracking.mp4';
import laserPoster from '../assets/cards/on-head/card-laser-tracking.png';
import autonomousClip from '../assets/cards/on-head/card-autonomous.mp4';
import autonomousPoster from '../assets/cards/on-head/card-autonomous.png';
import readyClip from '../assets/cards/on-head/ready.mp4';
import readyPoster from '../assets/cards/on-head/ready.png';

/** `image` is the printed card's front, for the cards of the accessory pack
 *  (`nfc_images/`, trimmed of its bleed): the screen shows the card to take. */
type Card = { text: string; name: string; does: string; image?: string };

/** What the duck does when one of these is touched to its head. The text is
 *  `nfcd`'s (`modes.rs`, `photo.rs`, `ndef.rs`); the name is the one printed
 *  on the card. */
const CARDS: Card[] = [
  { text: 'walk_mode', name: 'Walking', does: 'Control the duck with the gamepad.', image: walkingImage },
  {
    text: 'roller_skating_mode',
    name: 'Roller skating',
    does: 'Switch to roller skating mode.',
    image: rollerImage,
  },
  {
    text: 'soccer_mode',
    name: 'Soccer',
    does: 'Tracks the ball on its own, or kick it with the gamepad.',
    image: soccerImage,
  },
  {
    text: 'laser_mode',
    name: 'Laser tracking',
    does: 'Follows a laser dot on the floor.',
    image: laserImage,
  },
  {
    text: 'autonomous_mode',
    name: 'Autonomous',
    does: 'Lives its own life: wanders, plays, chases.',
    image: autonomousImage,
  },
  { text: 'take_photo', name: 'Photo', does: 'Poses and takes a photo.' },
  {
    text: 'microduck_gamepad_pairing',
    name: 'Gamepad pairing',
    does: 'Pairs the gamepad that is in pairing mode.',
  },
];

/** Each accessory card going onto a seated duck's head: what the setup shows
 *  while it waits for that card. */
const ON_HEAD: Record<string, { clip: string; poster: string }> = {
  walk_mode: { clip: walkingClip, poster: walkingPoster },
  roller_skating_mode: { clip: rollerClip, poster: rollerPoster },
  soccer_mode: { clip: soccerClip, poster: soccerPoster },
  laser_mode: { clip: laserClip, poster: laserPoster },
  autonomous_mode: { clip: autonomousClip, poster: autonomousPoster },
};

/** The accessory pack's cards, in the order the setup walks through them. */
const ACCESSORY: Card[] = [
  'walk_mode',
  'roller_skating_mode',
  'soccer_mode',
  'laser_mode',
  'autonomous_mode',
].map((text) => CARDS.find((c) => c.text === text)!);

/** The pack's cards fanned like a hand, each with its tick when `done` says. */
function Fan({ done }: { done?: boolean[] }) {
  return (
    <div className="card-fan" aria-hidden>
      {ACCESSORY.map((c, i) => (
        <span key={c.text} className="card-fan-card">
          <img src={c.image} alt="" />
          {done && <Tick on={done[i]} />}
        </span>
      ))}
    </div>
  );
}

export type CardsView = 'home' | 'read' | 'write' | 'setup' | 'guide';

// ── home ─────────────────────────────────────────────────────────────────────

/**
 * **The accessory setup is the thing to do here**, so it is the big card on
 * top, with the pack's cards fanned out and the one orange button of the page
 * — it is what somebody who just opened the pack came for. Read and Write are
 * the tools behind it, side by side under it.
 */
export function CardsHome({
  onOpen,
  ready = false,
}: {
  onOpen: (view: Exclude<CardsView, 'home'>) => void;
  /** The accessory cards are already set up: their setup is then not the
   *  page's big card but a small button on top, to how they are played. */
  ready?: boolean;
}) {
  return (
    <div className="software cards cards-home">
      <h1>NFC cards</h1>
      <p className="sub">Your duck reads and writes cards with its head and beak.</p>

      {ready && (
        <button className="cards-mine" onClick={() => onOpen('guide')}>
          <span className="cards-mine-fan" aria-hidden>
            {ACCESSORY.slice(0, 3).map((c) => (
              <img key={c.text} src={c.image} alt="" />
            ))}
          </span>
          <span className="cards-mine-text">
            <span className="cards-mine-title">Accessory cards</span>
            <span className="cards-mine-sub">How to use them</span>
          </span>
          <span className="cards-mine-go" aria-hidden>
            ›
          </span>
        </button>
      )}

      {!ready && (
        <section className="cards-hero">
          <span className="cards-hero-tag">Accessory pack</span>
          <Fan />
          <h2 className="cards-hero-title">Set up your cards</h2>
          <p className="cards-hero-sub">
            Stick the stickers, flash each card with the right information, and all{' '}
            {ACCESSORY.length} are ready to play.
          </p>
          <button className="primary" onClick={() => onOpen('setup')}>
            Start
          </button>
        </section>
      )}

      <div className="cards-tools">
        <button className="cards-tool read" onClick={() => onOpen('read')}>
          <span className="cards-tool-title">Read</span>
          <span className="cards-tool-sub">What’s written on a card.</span>
        </button>
        <button className="cards-tool write" onClick={() => onOpen('write')}>
          <span className="cards-tool-title">Write</span>
          <span className="cards-tool-sub">Flash your own information.</span>
        </button>
      </div>

      <p className="sub center cards-foot">
        Works with NTAG213, NTAG215 and NTAG216 stickers and cards, and ISO 15693 (NFC
        Type 5) tags.
      </p>
    </div>
  );
}

// ── how to use them ──────────────────────────────────────────────────────────

/** The accessory cards once set up: the setup's last page again — the duck
 *  taking them one after the other, the modes they put it in, and what they
 *  are for. Setting them up again is at the bottom, for a card rewritten or
 *  lost. */
export function CardsGuide({ onSetup }: { onSetup: () => void }) {
  return (
    <div className="software cards cards-guide">
      <h1>Accessory cards</h1>
      <ReadyShow />
      <button className="quiet cards-guide-again" onClick={onSetup}>
        Set them up again
      </button>
    </div>
  );
}

// ── waiting for a card ───────────────────────────────────────────────────────

/** The seconds left on the duck's wait, from when it was asked. */
function useLeft(until: number | null): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [until]);
  return left;
}

/** "Touch the card to the duck's head", with how long it is still listening. */
function Listening({
  title,
  until,
  where = 'the duck’s head',
}: {
  title: string;
  until: number;
  where?: string;
}) {
  const left = useLeft(until);
  return (
    <section className="card-block accent" aria-live="polite">
      <span className="stat-label">{title}</span>
      <span className="verdict">Touch the card to {where}</span>
      <span className="stat-sub">
        {left > 0 ? `The duck is listening for ${left} s more.` : 'Waiting for the duck’s answer…'}{' '}
        Hold it still until the duck answers.
      </span>
    </section>
  );
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How long each hold asks for, and how often it is asked again: the duck
 *  ends it on its own once the screen stops asking. */
const HOLD_S = 30;
const HOLD_EVERY_MS = 10_000;

/**
 * **The duck's cards held off while a card page is open** (`nfc.hold`): a
 * card touched to its head is read, but switches no mode, starts no pairing
 * and takes no photo — between two reads, between two cards, after a wait
 * ran out. Said again every 10 s, ended when the page closes.
 *
 * True once the duck holds them; false on a robot from before the hold
 * (v75) or a call that failed, and the page then guards the old way, with a
 * read always waiting (`useReading`) — gaps and all.
 */
/**
 * The duck holds still while the cards are set up: standing, it sits down
 * first, then its policy is stopped, so neither its legs nor its head (the
 * idle look-around runs seated too) move under a card being placed on it. On
 * leaving it drives again, still seated — only if it was driving when the
 * page opened, so a duck somebody had stopped stays stopped.
 */
function useStill() {
  useEffect(() => {
    let gone = false;
    let stopped = false;
    void (async () => {
      try {
        const p = await robotPolicies();
        if (gone || !p.enabled) return;
        // Standing, it sits first: a stop holds a seated duck in its seat
        // (`robotd`), where a standing one would be left on stiff legs.
        if (p.sitting !== true) {
          const sat = await robotDo('sit_toggle');
          if (sat.accepted)
            await settle(robotPolicies, (now) => gone || now.sitting === true, {
              tries: 20,
              gap: 400,
            });
          if (gone) return;
        }
        stopped = true;
        await stopDriving();
      } catch {
        // It keeps moving: the setup still works, only less comfortably.
      }
    })();
    return () => {
      gone = true;
      if (stopped) void startDriving().catch(() => {});
    };
  }, []);
}

function useHold(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    let alive = true;
    let supported = true;
    const ask = async () => {
      if (!supported) return;
      try {
        const yes = await nfcHold(true, HOLD_S);
        if (!yes) supported = false;
        if (alive) setHeld(yes);
      } catch {
        if (alive) setHeld(false);
      }
    };
    void ask();
    const every = setInterval(() => void ask(), HOLD_EVERY_MS);
    return () => {
      alive = false;
      clearInterval(every);
      if (supported) void nfcHold(false).catch(() => {});
    };
  }, []);
  return held;
}

/**
 * Keeps a read asked of the duck while `on`, again and again: a card touched
 * then is read — handed to `onRead` — and never acted on.
 *
 * A card left on the head answers every read at once, so the same card twice
 * in a row is not handed over again, and the next read waits a little first.
 * Each read is a quack from the duck: that is the price of a quiet screen.
 */
function useReading(on: boolean, onRead: (result: NfcReadResult) => void) {
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(onRead);
  latest.current = onRead;
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let last: string | undefined;
    void (async () => {
      while (alive) {
        try {
          const read = await nfcRead(WAIT_S);
          if (!alive) return;
          setError(null);
          if (!read.read && /no tag touched in time/i.test(read.reason ?? '')) {
            last = undefined;
            continue;
          }
          const same = read.uid !== undefined && read.uid === last;
          last = read.uid ?? undefined;
          if (!same) latest.current(read);
          await pause(LIFT_MS);
        } catch (e) {
          if (!alive) return;
          setError(String(e));
          await pause(3000);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [on]);
  return error;
}

type Outcome = { ok: boolean; title: string; text?: string };

function OutcomeBlock({ outcome }: { outcome: Outcome }) {
  return (
    <section className={`card-block ${outcome.ok ? 'uptodate' : ''}`} aria-live="polite">
      <span className={outcome.ok ? 'verdict' : 'row-main'}>{outcome.title}</span>
      {outcome.text && <span className="stat-sub">{outcome.text}</span>}
    </section>
  );
}

/** The card the records name, if the duck acts on one of them. */
function cardIn(result: NfcReadResult): Card | undefined {
  const texts = (result.records ?? []).map((r) => r.value.trim());
  return CARDS.find((c) => texts.includes(c.text));
}

// ── read ─────────────────────────────────────────────────────────────────────

/**
 * What is on a card, as it is written: any text, not only the cards this app
 * knows. The duck reads it without acting on it.
 */
export function CardsRead() {
  useHold();
  const [result, setResult] = useState<NfcReadResult | null>(null);
  const error = useReading(true, setResult);

  const texts = (result?.records ?? []).map((r) => r.value);

  return (
    <div className="software cards">
      <h1>Read a card</h1>
      <p className="sub">Place a card on the duck’s head or beak.</p>
      <section className="card-block accent" aria-live="polite">
        <span className="stat-label">Reading</span>
        <span className="verdict">Touch a card to the duck’s head or beak</span>
        <span className="stat-sub">The duck is listening. What the card says shows below.</span>
      </section>
      {result?.read ? (
        <section className="card-block uptodate" aria-live="polite">
          <span className="stat-label">On this card</span>
          {texts.length > 0 ? (
            texts.map((text, i) => (
              <p key={i} className="card-text">
                {text}
              </p>
            ))
          ) : (
            <p className="card-text empty">This card is blank.</p>
          )}
        </section>
      ) : (
        result && (
          <OutcomeBlock
            outcome={{ ok: false, title: 'Nothing was read.', text: reasonInWords(result.reason) }}
          />
        )
      )}
      {error && <ErrorNote text={error} />}
    </div>
  );
}

// ── write ────────────────────────────────────────────────────────────────────

/**
 * Write your own text, or one of the cards the duck acts on.
 *
 * **Cancel lets go of the wait, not the duck.** The duck has no way to call a
 * write off: it keeps listening until its time runs out, and writes a card
 * touched before then. So Cancel gives the screen back, says so, and keeps the
 * next write until the duck is free — a result that comes in all the same is
 * still shown.
 */
export function CardsWrite() {
  useHold();
  const [busy, setBusy] = useState<{ label: string; text: string; until: number } | null>(null);
  const [letGo, setLetGo] = useState(false);
  /** For the answer: a wait let go of that runs out is no news. */
  const letGoNow = useRef(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const left = useLeft(busy?.until ?? null);

  async function write(text: string, label: string) {
    setOutcome(null);
    setError(null);
    setLetGo(false);
    letGoNow.current = false;
    setBusy({ label, text, until: Date.now() + WAIT_S * 1000 });
    try {
      const result = await nfcWrite(text, WAIT_S);
      setOutcome(
        result.written
          ? {
              ok: true,
              title: `✓ ${label} card written`,
              text: 'Written and read back. Lift it off.',
            }
          : letGoNow.current && /no tag touched in time/i.test(result.reason ?? '')
            ? null
            : { ok: false, title: 'Nothing was written.', text: reasonInWords(result.reason) },
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
      setLetGo(false);
    }
  }

  const text = custom.trim();
  const waiting = busy !== null && !letGo;

  return (
    <div className="software cards">
      <h1>Write a card</h1>
      <p className="sub">Type your text, or pick a card below, then touch it to the duck’s head.</p>

      {waiting ? (
        <section className="card-block accent card-writing" aria-live="polite">
          <span className="stat-label">Writing</span>
          <span className="verdict">Place the card on the duck’s head</span>
          <p className="card-text">{busy?.text}</p>
          <span className="stat-sub">
            {left > 0 ? `The duck is listening for ${left} s more.` : 'Waiting for the duck’s answer…'}{' '}
            Hold it still until the duck answers.
          </span>
          <button className="quiet card-cancel" onClick={() => {
              letGoNow.current = true;
              setLetGo(true);
            }}>
            Cancel
          </button>
        </section>
      ) : (
        <form
          className="card-write-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (text && !busy) void write(text, `“${text}”`);
          }}
        >
          <label htmlFor="card-text" className="stat-label">
            Your text
          </label>
          <textarea
            id="card-text"
            rows={3}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="What the card should say"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <button type="submit" className="primary" disabled={busy !== null || !text}>
            Write it
          </button>
          {busy && (
            <span className="stat-sub">
              Cancelled. The duck still writes a card touched in the next {left} s.
            </span>
          )}
        </form>
      )}
      {outcome && <OutcomeBlock outcome={outcome} />}
      {error && <ErrorNote text={error} />}

      <h2>Or a ready-made card</h2>
      <ul className="rows menu with-cards">
        {CARDS.map((card) => (
          <li key={card.text}>
            <button
              className="row"
              disabled={busy !== null}
              onClick={() => void write(card.text, card.name)}
            >
              {card.image ? (
                <img className="row-card" src={card.image} alt="" />
              ) : (
                <span className="row-card blank" aria-hidden />
              )}
              <span className="row-main">{card.name}</span>
              <span className="row-sub">{card.does}</span>
              <span className="chev" aria-hidden>
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── accessory setup ──────────────────────────────────────────────────────────

/** Where one card of the setup is. */
type Step =
  | { at: 'ready' }
  | { at: 'waiting'; until: number }
  | { at: 'lift'; name: string }
  | { at: 'writing' }
  | { at: 'checking' }
  | { at: 'done' }
  | { at: 'failed'; why: string };

/**
 * The accessory pack's cards, in order: stickers first, then one page each.
 *
 * **Written, then read back on its own.** The duck already compares what it
 * wrote, but the read here is a second, separate touch that goes the way the
 * card will be used — a fresh `nfc.read` that has to name this card — so a
 * green tick is a card that reads as itself. The card is still on the head
 * when the read is asked, so it answers at once.
 *
 * **A card page is always listening.** A card touched with nothing asked of
 * the duck does what it says — a Walking card sets it walking. So a read
 * starts as the page opens, and is asked again when its wait runs out: a card
 * touched on a page is read, never acted on. There is no Write button.
 *
 * **Read first, then write.** The card just set up may still sit on the head
 * when Next is touched, and a write would take it. So the page reads first: a
 * card already set up here is asked to be lifted off; any other is written at
 * once — it is still on the head — then read back.
 */
export function CardsSetup({
  onDone,
  onReady,
}: {
  onDone: () => void;
  /** All the accessory cards are set up: kept, so the menu shows it. */
  onReady?: () => void;
}) {
  const held = useHold();
  useStill();
  /** `-1` is the sticker page; `ACCESSORY.length` the end. The mock's
   *  `&step=card` and `&step=ready` open on the first card and the end. */
  const [index, setIndex] = useState(
    MOCK_STEP === 'card' ? 0 : MOCK_STEP === 'ready' ? ACCESSORY.length : -1,
  );
  const [done, setDone] = useState<boolean[]>(() => ACCESSORY.map(() => false));
  const [step, setStep] = useState<Step>({ at: 'ready' });
  const [error, setError] = useState<string | null>(null);

  const card = ACCESSORY[index];
  /** Off once the screen is left: a wait that runs out then is not asked again. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  /** The cards set up on this screen, by UID, and which they are. */
  const setUp = useRef(new Map<string, string>());

  async function flash() {
    setError(null);
    const fail = (why: string) => setStep({ at: 'failed', why });
    try {
      // Wait for a card that is not one already set up.
      let touched: NfcReadResult | undefined;
      for (let waits = 0, lifts = 0; waits < SETUP_WAITS && lifts < LIFTS; ) {
        setStep({ at: 'waiting', until: Date.now() + WAIT_S * 1000 });
        const read = await nfcRead(WAIT_S);
        if (!here.current) return;
        const before = read.uid ? setUp.current.get(read.uid) : undefined;
        if (read.read && before) {
          setStep({ at: 'lift', name: before });
          await pause(LIFT_MS);
          if (!here.current) return;
          lifts++;
          continue;
        }
        if (read.read || !/no tag touched in time/i.test(read.reason ?? '')) {
          touched = read;
          break;
        }
        waits++;
      }
      if (!touched) {
        fail(reasonInWords('no tag touched in time'));
        return;
      }
      if (!touched.read) {
        fail(reasonInWords(touched.reason));
        return;
      }

      setStep({ at: 'writing' });
      const written = await nfcWrite(card.text, VERIFY_S);
      if (!here.current) return;
      if (!written.written) {
        fail(
          /no tag touched in time/i.test(written.reason ?? '')
            ? 'The card left the duck’s head before it was written. Hold it still, and try again.'
            : reasonInWords(written.reason),
        );
        return;
      }

      setStep({ at: 'checking' });
      const read = await nfcRead(VERIFY_S);
      if (!here.current) return;
      const found = read.read ? cardIn(read) : undefined;
      if (found?.text === card.text) {
        if (read.uid) setUp.current.set(read.uid, card.name);
        setStep({ at: 'done' });
        setDone((d) => d.map((v, i) => v || i === index));
      } else if (!read.read) {
        fail('The card was written, but the duck could not read it back. Keep it on the head and try again.');
      } else {
        fail(`The card reads back as ${found ? `a ${found.name} card` : 'something else'}. Try again.`);
      }
    } catch (e) {
      if (!here.current) return;
      setError(String(e));
      fail('The duck did not answer.');
    }
  }

  // On the sticker page, a card touched is read and nothing more: held off
  // by the duck, or, on one too old to hold them, by a read always waiting.
  const guardError = useReading(index < 0 && !held, () => {});

  // All of them done: said once, so the menu stops making a big thing of it.
  const allDone = !card && index >= 0;
  useEffect(() => {
    if (allDone) onReady?.();
  }, [allDone]);

  // Each card page starts listening as it opens.
  useEffect(() => {
    if (card) void flash();
  }, [index]);

  function next() {
    setError(null);
    setStep({ at: 'ready' });
    setIndex((i) => i + 1);
  }

  const progress = (
    <ol className="setup-progress" aria-label="Cards set up">
      {ACCESSORY.map((c, i) => (
        <li
          key={c.text}
          className={`${done[i] ? 'ok' : ''} ${i === index ? 'here' : ''}`}
          title={c.name}
        >
          <img src={c.image} alt="" />
          <Tick on={done[i]} />
        </li>
      ))}
    </ol>
  );

  if (index < 0)
    return (
      <div className="software cards">
        <h1>Accessory cards</h1>
        <p className="sub">
          Your accessory pack has {ACCESSORY.length} NFC cards and {ACCESSORY.length} stickers.
          First, stick one sticker on each card.
        </p>
        <ul className="sticker-grid">
          {ACCESSORY.map((c) => (
            <li key={c.text}>
              <img src={c.image} alt="" />
              <span>{c.name}</span>
            </li>
          ))}
        </ul>
        <p className="sub">
          Then we’ll write them one by one.
        </p>
        {guardError && <ErrorNote text={guardError} />}
        <button className="primary" onClick={next}>
          The stickers are on
        </button>
      </div>
    );

  if (!card)
    return (
      <div className="software cards">
        <h1>Your cards are ready</h1>
        <ReadyShow />
        <button className="primary" onClick={onDone}>
          Done
        </button>
      </div>
    );

  const last = index === ACCESSORY.length - 1;

  return (
    <div className="software cards">
      <p className="setup-count">
        Card {index + 1} of {ACCESSORY.length}
      </p>
      {progress}
      <div className="setup-card">
        <span className="setup-card-image">
          <img src={card.image} alt={`The ${card.name} card`} />
          <Tick on={step.at === 'done'} big />
        </span>
        {ON_HEAD[card.text] ? (
          // Where it goes: on the seated duck's head.
          <OnHead key={card.text} {...ON_HEAD[card.text]} />
        ) : (
          <div>
            <h1>{card.name}</h1>
            <p className="setup-card-does">{card.does}</p>
          </div>
        )}
      </div>
      {ON_HEAD[card.text] && (
        <div className="setup-card-words">
          <h1>{card.name}</h1>
          <p className="setup-card-does">{card.does}</p>
        </div>
      )}

      {step.at === 'waiting' && (
        <Listening title={`Take the ${card.name} card`} until={step.until} />
      )}
      {step.at === 'lift' && (
        <section className="card-block accent" aria-live="polite">
          <span className="stat-label">Take the {card.name} card</span>
          <span className="verdict">Lift the {step.name} card off first</span>
          <span className="stat-sub">It is done. Then touch the {card.name} card to the duck’s head.</span>
        </section>
      )}
      {(step.at === 'writing' || step.at === 'checking') && (
        <section className="card-block accent" aria-live="polite">
          <span className="stat-label">{step.at === 'writing' ? 'Writing' : 'Checking'}</span>
          <span className="verdict">Keep it there…</span>
          <span className="stat-sub">
            {step.at === 'writing'
              ? 'The duck is writing the card.'
              : 'The duck is reading the card back.'}
          </span>
        </section>
      )}
      {step.at === 'done' && (
        <OutcomeBlock
          outcome={{ ok: true, title: 'Card ready', text: 'Written and read back. Lift it off.' }}
        />
      )}
      {step.at === 'failed' && (
        <OutcomeBlock outcome={{ ok: false, title: 'Not yet.', text: step.why }} />
      )}
      {error && <ErrorNote text={error} />}

      {step.at === 'done' ? (
        <button className="primary" onClick={next}>
          {last ? 'Finish' : 'Next'}
        </button>
      ) : (
        step.at === 'failed' && (
          <button className="primary" onClick={() => void flash()}>
            Try again
          </button>
        )
      )}
    </div>
  );
}

/** When the duck in `ready.mp4` opens its beak, seconds: once per card, in
 *  the order of [`ACCESSORY`] — the moment the card is read and its mode on. */
const READY_QUACKS = [2.08, 6.12, 10.2, 14.24, 18.28];
/** How long "Quack!" shows from each. */
const QUACK_FOR = 0.7;

/** The mode tab each accessory card switches to. */
const MODE_OF: Record<string, ModeKey> = {
  walk_mode: 'walk',
  roller_skating_mode: 'roller',
  soccer_mode: 'soccer_auto',
  laser_mode: 'laser',
  autonomous_mode: 'autonomous',
};

/**
 * The cards' last page: the duck in the middle taking them one after the
 * other, what they are for under it, and the modes on its right, the one
 * the card on its head has put it in lit — following the video, frame by
 * frame, as it loops.
 */
function ReadyShow() {
  const video = useRef<HTMLVideoElement | null>(null);
  const [t, setT] = useState(0);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      if (video.current) setT(video.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  // The last card read; none yet at the start of each loop.
  const current = READY_QUACKS.reduce((on, at, i) => (t >= at ? i : on), -1);
  const quacking = READY_QUACKS.some((at) => t >= at && t < at + QUACK_FOR);

  return (
    <>
      <p className="ready-done">✓ All {ACCESSORY.length} cards are set up.</p>
      <div className="ready-show">
        <div className="ready-duck" aria-hidden>
          <video ref={video} src={readyClip} poster={readyPoster} autoPlay loop muted playsInline />
          {quacking && <span className="ready-quack">Quack!</span>}
        </div>
        <ul className="ready-modes" aria-label="Modes">
          {ACCESSORY.map((c, i) => {
            const look = MODE_LOOK[MODE_OF[c.text]];
            return (
              <li
                key={c.text}
                className={i === current ? 'on' : ''}
                style={{ '--accent': look.accent } as CSSProperties}
              >
                <span className="mode-square" />
                {look.label}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="ready-words">
        <p>Put a card on the duck’s head to change its mode.</p>
        <p>Then drive it with the gamepad, or with Drive in the app.</p>
      </div>
    </>
  );
}

/** A short loop of a card going onto the duck's head. */
function OnHead({ clip, poster }: { clip: string; poster: string }) {
  return (
    <div className="on-head" aria-hidden>
      <video src={clip} poster={poster} autoPlay loop muted playsInline />
    </div>
  );
}

/** The tick that turns green once a card is written and read back. */
function Tick({ on, big = false }: { on: boolean; big?: boolean }) {
  return (
    <span className={`tick ${on ? 'on' : ''} ${big ? 'big' : ''}`} aria-label={on ? 'ready' : ''}>
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}

/** The duck's reasons are written for a terminal; the common ones, for a person. */
function reasonInWords(reason?: string): string {
  if (!reason) return 'The duck did not say why. Try again.';
  if (/no tag touched in time/i.test(reason))
    return 'No card reached the duck’s head in time. Try again, and hold it flat on top of the head.';
  if (/mifare classic/i.test(reason))
    return 'This is a MIFARE Classic card, which the duck cannot write. Use an NTAG sticker or card.';
  if (/e-ink/i.test(reason))
    return 'That is the e-ink display, which holds a picture rather than a card’s text.';
  if (/\blocked\b/i.test(reason)) return 'This card is locked, so it cannot be written again.';
  if (/too long/i.test(reason)) return 'That text does not fit on this card. Use a bigger one.';
  return `The duck says: ${reason}`;
}
