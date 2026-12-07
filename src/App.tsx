/**
 * The screens, and the thing underneath them.
 *
 * **Where the app opens is decided by what this phone knows.** No known robot:
 * the setup wizard, because there is nothing else to do. Any known robot: My
 * ducks, where the one that is in range is one tap away. A robot is never
 * opened without that tap — opening on its own is right for somebody with one
 * duck and wrong for anybody with two.
 *
 * **Except coming back to a robot the app was killed on.** iOS ends a
 * backgrounded app when it wants the memory; the person returning to it from
 * the app switcher is resuming, not choosing, so it reopens the page they left
 * (`robot/place.ts`). The session's serial check still refuses a different
 * duck at that address.
 *
 * The link banner is the visible half of `mobile-app.md` §4 — the session
 * reconnects and re-authenticates without being asked, and what a screen owes
 * the user is not a retry button but the knowledge that the app is doing
 * something rather than hung.
 */

import { useEffect, useState } from 'react';
import Ducks from './screens/Ducks';
import Drive from './screens/Drive';
import Fallback from './screens/Fallback';
import Software from './screens/Software';
import Gallery from './screens/Gallery';
import { CardsHome, CardsRead, CardsSetup, CardsWrite } from './screens/Cards';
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
import Wizard from './screens/Wizard';
import {
  knownRobots,
  onLinkState,
  openKnown,
  systemInfo,
  type Advertised,
  type LinkState,
} from './robot/api';
import { usePhotoWatch, type PhotoWatch } from './robot/photos';
import { forgetPlace, keepPlace, lastPlace } from './robot/place';
import { MOCK, MOCK_PAGE, MOCK_REACH } from './devmock';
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
  | 'vetbook'
  | 'help'
  | 'settings'
  | MachineryPage
  | SettingsPage
  | CardsPage;

/** NFC cards (`Cards.tsx`): its menu, and the three pages reached from it. */
type CardsPage = 'cards' | 'cards-read' | 'cards-write' | 'cards-setup';

/** What a back button says it goes back to. */
const BACK_WORDS: Partial<Record<Page, string>> = {
  profile: 'profile',
  settings: 'settings',
  health: 'health',
  cards: 'NFC cards',
};

/** Whichever robot the app is pointed at, however it got there. */
type Chosen = { name: string; address: string };

type View =
  | { at: 'starting' }
  | { at: 'ducks' }
  | { at: 'setup'; preselect?: Advertised; canLeave: boolean }
  /** Get help from My ducks, about a duck that would not open, or none. */
  | { at: 'help'; address: string | null }
  | { at: 'robot'; robot: Chosen };

export default function App() {
  const [view, setView] = useState<View>(
    MOCK ? { at: 'robot', robot: { name: 'Ducky-Duck', address: 'mock' } } : { at: 'starting' },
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

  useEffect(() => {
    // The pretend duck is always up, and has no events to listen to.
    if (MOCK) return;
    const stop = onLinkState(setLink);
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  useEffect(() => {
    if (MOCK) return;
    void knownRobots()
      .then(async (known) => {
        if (known.length === 0) return setView({ at: 'setup', canLeave: false });
        // Still known: it may have been forgotten from My ducks since.
        const was = lastPlace();
        const robot = was && known.find((r) => r.address === was.robot.address);
        if (!was || !robot) return setView({ at: 'ducks' });
        // Binds without connecting; the page's own calls connect, and the
        // pill says so meanwhile.
        try {
          await openKnown(robot.address, robot.serial);
        } catch {
          return setView({ at: 'ducks' });
        }
        setPage(was.page as Page);
        setTrail(was.trail as Page[]);
        setView({ at: 'robot', robot: { name: robot.name || was.robot.name, address: robot.address } });
      })
      .catch(() => setView({ at: 'setup', canLeave: false }));
  }, []);

  // Remember where the person is, for the launch after iOS kills the app.
  useEffect(() => {
    if (MOCK || view.at === 'starting') return;
    if (view.at === 'robot') keepPlace({ robot: view.robot, page, trail });
    else forgetPlace();
  }, [view, page, trail]);

  // Back from the background, reconnect now rather than at the next call: iOS
  // dropped the link, and a page that does not poll would sit on it.
  const usingLink = view.at === 'robot' || (view.at === 'setup' && link === 'up');
  useEffect(() => {
    if (MOCK || !usingLink) return;
    const shown = () => {
      if (!document.hidden) void systemInfo().catch(() => {});
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, [usingLink]);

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
    setView({ at: 'robot', robot });
  }

  if (view.at === 'starting') return <main />;

  if (view.at === 'ducks')
    return (
      <main>
        <Ducks
          onOpened={opened}
          onSetUp={(preselect) => setView({ at: 'setup', preselect, canLeave: true })}
          onHelp={(robot) => setView({ at: 'help', address: robot?.address ?? null })}
        />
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
          preselect={view.preselect}
          onCancel={view.canLeave ? () => setView({ at: 'ducks' }) : undefined}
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

  if (page === 'drive')
    return (
      <main className="land">
        <Fallback onBack={back}>
          <Drive onBack={back} />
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
          />
        </Fallback>
        {arrival}
      </main>
    );

  if (page === 'vetbook')
    return (
      <main>
        {top}
        <Fallback onBack={back}>
          <VetBook />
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
          <SettingsMenu onOpen={go} onGo={go} />
        </Fallback>
      </main>
    );

  if (page === 'wifi' || page === 'name' || page === 'account')
    return (
      <main>
        {top}
        <Fallback onBack={back}>
          <SettingsStep
            page={page}
            current={robot.name}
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

  if (page === 'cards' || page === 'cards-read' || page === 'cards-write' || page === 'cards-setup')
    return (
      <main>
        {top}
        <Fallback onBack={back}>
          {page === 'cards' ? (
            <CardsHome onOpen={(view) => go(`cards-${view}` as const)} />
          ) : page === 'cards-read' ? (
            <CardsRead />
          ) : page === 'cards-write' ? (
            <CardsWrite />
          ) : (
            <CardsSetup onDone={back} />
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
