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
import Play from './screens/Play';
import Robot from './screens/Robot';
import Setup from './screens/Setup';
import Wizard from './screens/Wizard';
import {
  knownRobots,
  linkMtu,
  onLinkState,
  robotGreeting,
  type Advertised,
  type Greeting,
  type LinkState,
} from './robot/api';
import './App.css';

/** **Three, and each of them answers to one person.**
 *
 * There were seven, which at phone width is seven buttons in a row with
 * truncated labels, and they were filed by which daemon answers rather than by
 * what somebody is doing: the two buttons that get the robot going sat under
 * "robot" beside a list of daemon versions, two tabs away from the moves they
 * are a precondition for, while "wifi", "logs" and "account" each held a tab
 * for something touched once.
 *
 * So: what you do with the duck, whether the duck is alright, and what you set
 * up once. `play` is first because it is why the app exists. */
const TABS = ['play', 'robot', 'set up'] as const;
type Tab = (typeof TABS)[number];

/** Whichever robot the app is pointed at, however it got there. */
type Chosen = { name: string; address: string };

type View =
  | { at: 'starting' }
  | { at: 'ducks' }
  | { at: 'setup'; preselect?: Advertised; canLeave: boolean }
  | { at: 'robot'; robot: Chosen };

export default function App() {
  const [view, setView] = useState<View>({ at: 'starting' });
  const [tab, setTab] = useState<Tab>('play');
  const [link, setLink] = useState<LinkState>('down');
  const [mtu, setMtu] = useState<number | null>(null);
  const [greeting, setGreeting] = useState<Greeting | null>(null);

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

  useEffect(() => {
    if (link === 'up') {
      void linkMtu().then(setMtu);
      void robotGreeting().then(setGreeting);
    }
  }, [link]);

  function opened(robot: Chosen) {
    setTab('play');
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
  return (
    <main>
      <button className="quiet back" onClick={() => setView({ at: 'ducks' })}>
        ← my ducks
      </button>
      <h1>{robot.name || robot.address}</h1>
      <p className={`sub link-${link}`}>
        {link === 'up' &&
          `connected${greeting?.daemon_version ? ` · ${greeting.daemon_version}` : ''}${
            mtu ? ` · mtu ${mtu}` : ''
          }`}
        {link === 'connecting' && 'connecting…'}
        {link === 'down' && 'not connected — the next action will connect'}
      </p>
      <nav>
        {TABS.map((name) => (
          <button key={name} aria-current={tab === name} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
      </nav>
      {tab === 'play' && <Play />}
      {tab === 'robot' && <Robot />}
      {tab === 'set up' && <Setup />}
    </main>
  );
}
