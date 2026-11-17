/**
 * The screens, and the thing underneath them.
 *
 * **Where the app opens is decided by what this phone knows.** No known robot:
 * the setup wizard, because there is nothing else to do. Any known robot: My
 * ducks, where the one that is in range is one tap away. A robot is never
 * opened without that tap — opening on its own is right for somebody with one
 * duck and wrong for anybody with two.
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
import Gamepad from './screens/Gamepad';
import { SettingsMenu, SettingsStep, type SettingsPage } from './screens/Settings';
import Status from './screens/Status';
import Wizard from './screens/Wizard';
import {
  knownRobots,
  onLinkState,
  systemInfo,
  type Advertised,
  type LinkState,
} from './robot/api';
import { usePhotoWatch, type PhotoWatch } from './robot/photos';
import './App.css';

/** **Two pages for a robot that is open: how it is, and driving it.**
 *
 * For a first release the robot view is what somebody opening a duck wants:
 * is it alright, and drive it. Moves, the Hub, wifi, logs and the rest of the
 * machinery are still in `screens/` (`Play`, `Setup`, `Robot`), unreachable
 * from here until they are given the same treatment. */
type Page = 'status' | 'drive' | 'software' | 'gamepad' | 'photos' | 'settings' | SettingsPage;

/** Whichever robot the app is pointed at, however it got there. */
type Chosen = { name: string; address: string };

type View =
  | { at: 'starting' }
  | { at: 'ducks' }
  | { at: 'setup'; preselect?: Advertised; canLeave: boolean }
  | { at: 'robot'; robot: Chosen };

export default function App() {
  const [view, setView] = useState<View>({ at: 'starting' });
  const [page, setPage] = useState<Page>('status');
  /** Where a settings step goes back to: the menu it was picked from, or the
   *  status page when it was reached straight from there (the wifi tile, the
   *  "no network" line under Drive). */
  const [returnTo, setReturnTo] = useState<'status' | 'settings'>('status');
  const [link, setLink] = useState<LinkState>('down');
  /** The photo the gallery opens on, when it was reached from the banner. */
  const [photoToOpen, setPhotoToOpen] = useState<string | undefined>();
  // Before any early return: a hook is called on every render or on none.
  const photos = usePhotoWatch(
    view.at === 'robot' ? view.robot.address : '',
    view.at === 'robot' && link === 'up',
    view.at === 'robot' && page === 'photos',
  );

  useEffect(() => {
    const stop = onLinkState(setLink);
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  useEffect(() => {
    void knownRobots()
      .then((known) =>
        setView(known.length === 0 ? { at: 'setup', canLeave: false } : { at: 'ducks' }),
      )
      .catch(() => setView({ at: 'setup', canLeave: false }));
  }, []);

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
    setPage('status');
    setReturnTo('status');
    setView({ at: 'robot', robot });
  }

  if (view.at === 'starting') return <main />;

  if (view.at === 'ducks')
    return (
      <main>
        <Ducks
          onOpened={opened}
          onSetUp={(preselect) => setView({ at: 'setup', preselect, canLeave: true })}
        />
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

  /** Open a settings step, remembering where it was opened from. */
  function step(to: SettingsPage, from: 'status' | 'settings') {
    setReturnTo(from);
    setPage(to);
  }

  const pill = (
    <span className={`link-pill ${link}`}>
      {link === 'up' ? 'connected' : link === 'connecting' ? 'connecting…' : 'reconnecting…'}
    </span>
  );

  if (page === 'drive')
    return (
      <main className="wide">
        <Fallback onBack={() => setPage('status')}>
          <Drive onBack={() => setPage('status')} />
        </Fallback>
      </main>
    );

  if (page === 'settings')
    return (
      <main>
        <div className="robot-top">
          <button className="quiet back" onClick={() => setPage('status')}>
            ← {robot.name || 'status'}
          </button>
          {pill}
        </div>
        <Fallback onBack={() => setPage('status')}>
          <SettingsMenu onOpen={(to) => step(to, 'settings')} />
        </Fallback>
      </main>
    );

  if (page === 'wifi' || page === 'name' || page === 'account') {
    const done = () => setPage(returnTo);
    return (
      <main>
        <div className="robot-top">
          <button className="quiet back" onClick={done}>
            ← {returnTo === 'settings' ? 'settings' : robot.name || 'status'}
          </button>
          {pill}
        </div>
        <Fallback onBack={done}>
          <SettingsStep
            page={page}
            current={robot.name}
            onDone={done}
            onRenamed={(name) => setView({ at: 'robot', robot: { ...robot, name } })}
          />
        </Fallback>
      </main>
    );
  }

  function seePhotos(open?: string) {
    setPhotoToOpen(open);
    setPage('photos');
  }

  const arrival = <Arrival watch={photos} onSee={seePhotos} />;

  if (page === 'photos')
    return (
      <main>
        <div className="robot-top">
          <button className="quiet back" onClick={() => setPage('status')}>
            ← {robot.name || 'status'}
          </button>
          {pill}
        </div>
        <h1>Photos</h1>
        <Fallback onBack={() => setPage('status')}>
          {/* Keyed on the photo, so a second banner tap opens its own. */}
          <Gallery key={photoToOpen ?? ''} watch={photos} open={photoToOpen} />
        </Fallback>
      </main>
    );

  if (page === 'software' || page === 'gamepad')
    return (
      <main>
        <div className="robot-top">
          <button className="quiet back" onClick={() => setPage('status')}>
            ← {robot.name || 'status'}
          </button>
          {pill}
        </div>
        <Fallback onBack={() => setPage('status')}>
          {page === 'software' ? <Software /> : <Gamepad />}
        </Fallback>
        {arrival}
      </main>
    );

  return (
    <main>
      <div className="robot-top">
        <button className="quiet back" onClick={() => setView({ at: 'ducks' })}>
          ← my ducks
        </button>
        {/* Bluetooth, which everything on this page is read over. Reconnects
            on its own; this only says it is doing so. */}
        {pill}
      </div>
      <h1>{robot.name || robot.address}</h1>
      <Fallback onBack={() => setView({ at: 'ducks' })}>
        <Status
          onDrive={() => setPage('drive')}
          onSoftware={() => setPage('software')}
          onGamepad={() => setPage('gamepad')}
          onJoinWifi={() => step('wifi', 'status')}
          onSettings={() => setPage('settings')}
          photos={photos}
          onPhotos={() => seePhotos()}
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
