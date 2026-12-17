/**
 * The screens, and the thing underneath them.
 *
 * **The app opens on the welcome screen** (My ducks): with no known robot it
 * is the duck saying hello and one button to set one up; with some, the ones
 * in range are one tap away. A robot is never
 * opened without that tap — opening on its own is right for somebody with one
 * duck and wrong for anybody with two.
 *
 * **Except coming back, soon after, to a robot the app was killed on.** iOS
 * ends a backgrounded app when it wants the memory; the person returning to it
 * within minutes is resuming, not choosing, so it reopens the page they left
 * (`robot/place.ts`). Later than that, My ducks as usual. A duck that refuses
 * its stored code, or turns out to be a different duck at that address, sends
 * the person back to My ducks, where the code is asked for on its card.
 *
 * The link banner is the visible half of `mobile-app.md` §4 — the session
 * reconnects and re-authenticates without being asked, and what a screen owes
 * the user is not a retry button but the knowledge that the app is doing
 * something rather than hung.
 */

import { useEffect, useRef, useState } from 'react';
import AppUpdate from './screens/AppUpdate';
import Ducks from './screens/Ducks';
import Drive from './screens/Drive';
import Fallback from './screens/Fallback';
import Software from './screens/Software';
import Gallery from './screens/Gallery';
import { CardsGuide, CardsHome, CardsRead, CardsSetup, CardsWrite } from './screens/Cards';
import Gamepad from './screens/Gamepad';
import {
  SettingsMenu,
  SettingsStep,
  type MachineryPage,
  type SettingsPage,
} from './screens/Settings';
import Home from './screens/Home';
import Profile from './screens/Profile';
import VetBook from './screens/VetBook';
import Help from './screens/Help';
import Status from './screens/Status';
import Wizard, { Customize } from './screens/Wizard';
import { CurrentColour, CurrentPattern } from './screens/DuckMark';
import { duckCardsReady, duckHasPack, duckPattern, setDuckCardsReady } from './robot/looks';
import { syncLooks } from './robot/syncLooks';
import { listenForBack, useBack } from './robot/backButton';
import { duckColour } from './robot/colours';
import {
  knownRobots,
  onLinkState,
  isPinError,
  openKnown,
  setImmersive,
  systemInfo,
  type LinkState,
} from './robot/api';
import { usePhotoWatch, type PhotoWatch } from './robot/photos';
import { forgetPlace, keepPlace, lastPlace, stampPlace } from './robot/place';
import { MOCK, MOCK_CARDS, MOCK_PAGE, MOCK_REACH } from './devmock';
import './App.css';

/** **A robot opens on its home screen: things to make it do.** How it is
 * (`health`), its software, gamepad and settings are behind ⚙. The Hub, logs
 * and the rest of the machinery are still in `screens/` (`Play`, `Setup`,
 * `Robot`), unreachable from here until they are given the same treatment. */
type Page =
  | 'home'
  | 'drive'
  | 'photos'
  | 'profile'
  /** Name, colour and stickers, from the profile's head. */
  | 'looks'
  | 'vetbook'
  | 'help'
  | 'settings'
  | MachineryPage
  | SettingsPage
  | CardsPage;

/** NFC cards (`Cards.tsx`): its menu, and the three pages reached from it. */
type CardsPage = 'cards' | 'cards-read' | 'cards-write' | 'cards-setup' | 'cards-guide';

/** What a back button says it goes back to. */
const BACK_WORDS: Partial<Record<Page, string>> = {
  profile: 'profile',
  settings: 'settings',
  health: 'health',
  cards: 'NFC cards',
};

/** Back from the background, how many times to try reaching the duck before
 *  leaving it to the page's own calls, and how long to wait between tries.
 *  Each try is already a full connect, rescan included (`session.rs`). */
const RECONNECT_TRIES = 3;
const RECONNECT_WAIT_MS = 5_000;

/** An answer that no retry will change: the stored code is refused, or the
 *  duck at that address is not this one. Both are settled on My ducks. */
const notThisWay = (e: unknown) =>
  isPinError(e) || String(e).startsWith('This is a different robot');

/** Whichever robot the app is pointed at, however it got there. The serial,
 *  where known, is what its colour is kept under (`robot/colours.ts`). */
type Chosen = { name: string; address: string; serial?: string | null };

type View =
  | { at: 'starting' }
  | { at: 'ducks' }
  | { at: 'setup' }
  /** Get help from My ducks, about a duck that would not open, or none. */
  | { at: 'help'; address: string | null }
  | { at: 'robot'; robot: Chosen };

export default function App() {
  const [view, setView] = useState<View>(
    MOCK === 'welcome'
      ? { at: 'ducks' }
      : MOCK === 'setup'
        ? { at: 'setup' }
        : MOCK
          ? { at: 'robot', robot: { name: 'Ducky-Duck', address: 'mock' } }
          : { at: 'starting' },
  );
  const [page, setPage] = useState<Page>((MOCK_PAGE as Page | null) ?? 'home');
  /** The pages behind this one, so back goes where the person came from: the
   *  software page is reached from home's update banner, from health and from
   *  settings, and each wants its own way back. */
  const [trail, setTrail] = useState<Page[]>([]);
  /** The mode the camera screen switches on when it opens. */
  const [link, setLink] = useState<LinkState>(MOCK && !MOCK_REACH ? 'up' : 'down');
  /** The photo the gallery opens on, when it was reached from the banner. */
  const [photoToOpen, setPhotoToOpen] = useState<string | undefined>();
  // Before any early return: a hook is called on every render or on none.
  const photos = usePhotoWatch(
    view.at === 'robot' ? view.robot.address : '',
    view.at === 'robot' && link === 'up',
    view.at === 'robot' && page === 'photos',
  );

  // Android's back: a page back, home back to My ducks, and the app closes
  // only from My ducks (`robot/backButton.ts`). The setup's own steps, and
  // what is open over a page, go first.
  useEffect(listenForBack, []);
  // **Full screen, everywhere**: Android's status and navigation bars hidden,
  // a swipe from the edge bringing them back for a moment. The app is drawn
  // edge to edge, so on a phone with the three-button bar it sat over the
  // bottom of every page. Again on coming back, in case Android showed them.
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'visible') void setImmersive(true).catch(() => {});
    };
    hide();
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useBack(
    view.at === 'robot'
      ? page === 'home'
        ? () => setView({ at: 'ducks' })
        : () => back()
      : view.at === 'help' || view.at === 'setup'
        ? () => setView({ at: 'ducks' })
        : null,
  );

  useEffect(() => {
    // The pretend duck is always up, and has no events to listen to.
    if (MOCK) return;
    const stop = onLinkState(setLink);
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  /** Set by a resumed launch, so the reconnect below starts without waiting
   *  for a return from the background. */
  const resumed = useRef(false);
  useEffect(() => {
    if (MOCK) return;
    void knownRobots()
      .then(async (known) => {
        if (known.length === 0) return setView({ at: 'ducks' });
        // Still known: it may have been forgotten from My ducks since.
        const was = lastPlace();
        const robot = was && known.find((r) => r.address === was.robot.address);
        if (!was || !robot) return setView({ at: 'ducks' });
        // Binds without connecting. The reconnect below makes the first call,
        // and the pill says so meanwhile.
        try {
          await openKnown(robot.address, robot.serial);
        } catch {
          return setView({ at: 'ducks' });
        }
        // An unknown name from an older or newer app falls through to Home.
        setPage(was.page as Page);
        setTrail(was.trail as Page[]);
        resumed.current = true;
        setView({
          at: 'robot',
          robot: { name: robot.name || was.robot.name, address: robot.address, serial: robot.serial },
        });
      })
      .catch(() => setView({ at: 'ducks' }));
  }, []);

  // Remember where the person is, for the launch after iOS kills the app.
  useEffect(() => {
    if (MOCK || view.at === 'starting') return;
    if (view.at === 'robot') keepPlace({ robot: view.robot, page, trail });
    else forgetPlace();
  }, [view, page, trail]);

  // The resume window counts from going to the background, the last moment
  // the app is sure to see before iOS kills it.
  useEffect(() => {
    if (MOCK) return;
    const hidden = () => {
      if (document.hidden) stampPlace();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, []);

  /** Setup only has a duck to reconnect to once it has reached one. The link
   *  is down by the time the app is back, so remember that it was up. */
  const [setupReached, setSetupReached] = useState(false);
  useEffect(() => {
    if (view.at !== 'setup') setSetupReached(false);
    else if (link === 'up') setSetupReached(true);
  }, [view.at, link]);

  // Back from the background, reconnect now rather than at the next call: iOS
  // dropped the link, and a page that does not poll would sit on it. A try
  // that fails is tried again a few times, since the radio can take a moment
  // to come back. A duck that refuses its code, or is not this one, sends the
  // person to My ducks, where its card asks for the code.
  const robotAddress = view.at === 'robot' ? view.robot.address : null;
  const usingLink = robotAddress !== null || (view.at === 'setup' && setupReached);
  useEffect(() => {
    if (MOCK || !usingLink) return;
    let round = 0;
    let wait: number | undefined;
    const reach = async (mine: number, left: number) => {
      if (mine !== round || document.hidden) return;
      try {
        const info = await systemInfo();
        if (robotAddress === null) return;
        await syncLooks({ serial: info.serial, address: robotAddress }, info);
        // The heads are read from browser storage on each render: draw again.
        if (mine === round) setView((v) => ({ ...v }));
      } catch (e) {
        if (mine !== round) return;
        if (notThisWay(e)) {
          if (robotAddress !== null)
            setView((v) => (v.at === 'robot' && v.robot.address === robotAddress ? { at: 'ducks' } : v));
          return;
        }
        if (left > 1) wait = window.setTimeout(() => void reach(mine, left - 1), RECONNECT_WAIT_MS);
      }
    };
    const start = () => {
      window.clearTimeout(wait);
      void reach(++round, RECONNECT_TRIES);
    };
    const shown = () => {
      if (!document.hidden) start();
    };
    if (resumed.current) {
      resumed.current = false;
      start();
    }
    document.addEventListener('visibilitychange', shown);
    return () => {
      round = -1;
      window.clearTimeout(wait);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [usingLink, robotAddress]);

  // Renew the secure BLE lease while someone is using this duck, including during a
  // long update or a quiet wizard step. A hidden/closed app must stop retaining it.
  useEffect(() => {
    if (link !== 'up' || (view.at !== 'robot' && view.at !== 'setup')) return;
    let pending = false;
    const timer = window.setInterval(() => {
      if (document.hidden || pending) return;
      pending = true;
      void systemInfo().catch(() => {}).finally(() => { pending = false; });
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [link, view.at]);

  function opened(robot: Chosen) {
    setPhotoToOpen(undefined);
    setPage('home');
    setTrail([]);
    // Only what a Chosen is: My ducks hands over the whole remembered robot,
    // PIN included, and this is kept in browser storage (`keepPlace`).
    setView({ at: 'robot', robot: { name: robot.name, address: robot.address, serial: robot.serial } });
  }

  if (view.at === 'starting') return <main />;

  if (view.at === 'ducks')
    return (
      <main>
        <Ducks
          onOpened={opened}
          onSetUp={() => setView({ at: 'setup' })}
          onHelp={(robot) => setView({ at: 'help', address: robot?.address ?? null })}
        />
        <AppUpdate />
      </main>
    );

  if (view.at === 'help')
    return (
      <main>
        <div className="robot-top">
          <button className="quiet back" onClick={() => setView({ at: 'ducks' })}>
            ← My ducks
          </button>
        </div>
        <Fallback onBack={() => setView({ at: 'ducks' })}>
          <Help
            address={view.address}
            link={link}
            inRobot={false}
            onDone={() => setView({ at: 'ducks' })}
          />
        </Fallback>
      </main>
    );

  if (view.at === 'setup')
    return (
      <main>
        <Wizard
          onCancel={() => setView({ at: 'ducks' })}
          onDone={opened}
        />
      </main>
    );

  const { robot } = view;

  function go(to: Page) {
    setTrail((was) => [...was, page]);
    setPage(to);
  }

  function back() {
    setPage(trail[trail.length - 1] ?? 'home');
    setTrail((was) => was.slice(0, -1));
  }

  /** Straight back to the duck's menu, whatever was opened on the way. */
  function toMenu() {
    setPage('home');
    setTrail([]);
  }


  function seePhotos(open?: string) {
    setPhotoToOpen(open);
    go('photos');
  }

  const pill = (
    <span className={`link-pill ${link}`}>
      {link === 'up' ? 'connected' : link === 'connecting' ? 'connecting…' : 'reconnecting…'}
    </span>
  );

  const behind = trail[trail.length - 1] ?? 'home';
  const top = (
    <div className="robot-top">
      <button className="quiet back" onClick={back}>
        ← {BACK_WORDS[behind] ?? (robot.name || 'home')}
      </button>
      {pill}
    </div>
  );

  const arrival = <Arrival watch={photos} onSee={seePhotos} />;

  // The duck's own colour, for every head drawn on its pages. Read on each
  // render: it is a lookup in browser storage, and Settings changes it.
  return (
    <CurrentColour.Provider value={duckColour(robot)}>
      <CurrentPattern.Provider value={duckPattern(robot)}>{robotPage()}</CurrentPattern.Provider>
    </CurrentColour.Provider>
  );

  function robotPage() {
    if (page === 'drive')
      return (
        <main className="land">
          <Fallback onBack={back}>
            <Drive onBack={back} pack={duckHasPack(robot) === true} />
          </Fallback>
        </main>
      );

    if (page === 'profile')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            <Profile
              name={robot.name || robot.address}
              photos={photos}
              onPhotos={() => seePhotos()}
              onHealth={() => go('health')}
              onVetbook={() => go('vetbook')}
              onSettings={() => go('settings')}
              onHelp={() => go('help')}
              onLooks={() => go('looks')}
            />
          </Fallback>
          {arrival}
        </main>
      );

    if (page === 'looks')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            <div className="md-screen md-inset">
              <Customize
                duck={robot}
                current={robot.name}
                done="Save"
                onDone={(name) => {
                  setView({ at: 'robot', robot: { ...robot, name } });
                  back();
                }}
              />
            </div>
          </Fallback>
        </main>
      );

    if (page === 'vetbook')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            <VetBook name={robot.name} onAccount={() => go('account')} />
          </Fallback>
          {arrival}
        </main>
      );

    if (page === 'help')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            <Help address={robot.address} link={link} inRobot />
          </Fallback>
        </main>
      );

    if (page === 'settings')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            <SettingsMenu duck={robot} onOpen={go} onGo={go} />
          </Fallback>
        </main>
      );

    if (page === 'wifi' || page === 'name' || page === 'colour' || page === 'account')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            <SettingsStep
              page={page}
              current={robot.name}
              duck={robot}
              onDone={back}
              onRenamed={(name) => setView({ at: 'robot', robot: { ...robot, name } })}
            />
          </Fallback>
        </main>
      );

    if (page === 'photos')
      return (
        <main>
          {top}
          <h1>Photos</h1>
          <Fallback onBack={back}>
            {/* Keyed on the photo, so a second banner tap opens its own. */}
            <Gallery key={photoToOpen ?? ''} watch={photos} open={photoToOpen} />
          </Fallback>
        </main>
      );

    if (
      page === 'cards' ||
      page === 'cards-read' ||
      page === 'cards-write' ||
      page === 'cards-setup' ||
      page === 'cards-guide'
    )
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            {page === 'cards' ? (
              <CardsHome
                onOpen={(view) => go(`cards-${view}` as const)}
                ready={MOCK !== null ? MOCK_CARDS : duckCardsReady(robot)}
              />
            ) : page === 'cards-read' ? (
              <CardsRead />
            ) : page === 'cards-write' ? (
              <CardsWrite />
            ) : page === 'cards-guide' ? (
              <CardsGuide onSetup={() => go('cards-setup')} />
            ) : (
              <CardsSetup onDone={toMenu} onReady={() => setDuckCardsReady(robot)} />
            )}
          </Fallback>
          {arrival}
        </main>
      );

    if (page === 'software' || page === 'gamepad')
      return (
        <main>
          {top}
          <Fallback onBack={back}>
            {page === 'software' ? <Software /> : <Gamepad />}
          </Fallback>
          {arrival}
        </main>
      );

    if (page === 'health')
      return (
        <main>
          {top}
          <h1>Health</h1>
          <Fallback onBack={back}>
            <Status
              onSoftware={() => go('software')}
              onGamepad={() => go('gamepad')}
              onJoinWifi={() => go('wifi')}
              photos={photos}
              onPhotos={() => seePhotos()}
            />
          </Fallback>
          {arrival}
        </main>
      );

    return (
      <main>
        <div className="robot-top">
          <button className="quiet back" onClick={() => setView({ at: 'ducks' })}>
            ‹ my ducks
          </button>
          {/* Bluetooth, which everything on this page is sent over. Reconnects
              on its own; this only says it is doing so. */}
          {pill}
        </div>
        <Fallback onBack={() => setView({ at: 'ducks' })}>
          <Home
            address={robot.address}
            pack={duckHasPack(robot) === true}
            name={robot.name || robot.address}
            photos={photos}
            onHealth={() => go('health')}
            onProfile={() => go('profile')}
            onDrive={() => go('drive')}
            onSoftware={() => go('software')}
            onJoinWifi={() => go('wifi')}
            onCards={() => go('cards')}
          />
        </Fallback>
        {arrival}
      </main>
    );
  }
}

/** "Your duck took a photo", wherever the app is, while it is watching. */
function Arrival({ watch, onSee }: { watch: PhotoWatch; onSee: (open: string) => void }) {
  const newest = watch.arrived[0];
  if (!newest) return null;
  const more = watch.arrived.length - 1;
  return (
    <div className="photo-arrival" role="status">
      <button className="photo-arrival-main" onClick={() => onSee(newest.name)}>
        <span className="row-main">Your duck took a photo</span>
        <span className="sub">{more > 0 ? `and ${more} more · ` : ''}tap to see it</span>
      </button>
      <button className="quiet" aria-label="Dismiss" onClick={watch.dismissArrived}>
        ✕
      </button>
    </div>
  );
}
