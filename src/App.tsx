/**
 * Two screens and the thing underneath them.
 *
 * The link banner is the visible half of `mobile-app.md` §4: the session
 * reconnects and re-authenticates without being asked, and every screen has to
 * tolerate that happening mid-tap. What a screen owes the user is not a retry
 * button — it is knowing that the app is doing something rather than hung.
 */

import { useEffect, useState } from 'react';
import Robots from './screens/Robots';
import Update from './screens/Update';
import Wifi from './screens/Wifi';
import { linkMtu, onLinkState, type Advertised, type LinkState } from './robot/api';
import './App.css';

type Tab = 'wifi' | 'update';

export default function App() {
  const [robot, setRobot] = useState<Advertised | null>(null);
  const [tab, setTab] = useState<Tab>('wifi');
  const [link, setLink] = useState<LinkState>('down');
  const [mtu, setMtu] = useState<number | null>(null);

  useEffect(() => {
    const stop = onLinkState(setLink);
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  // The MTU is a diagnostic, not a feature — but it is *the* number
  // `app-path-design.md` §3.6 is about, and having it on screen is how anyone
  // notices a link that came back at the 20-byte floor.
  useEffect(() => {
    if (link === 'up') void linkMtu().then(setMtu);
  }, [link]);

  return (
    <main>
      {robot === null ? (
        <Robots onPicked={setRobot} />
      ) : (
        <>
          <button className="quiet back" onClick={() => setRobot(null)}>
            ← robots
          </button>
          <h1>{robot.name || robot.address}</h1>
          <p className={`sub link-${link}`}>
            {link === 'up' && `connected${mtu ? ` · mtu ${mtu}` : ''}`}
            {link === 'connecting' && 'connecting…'}
            {link === 'down' && 'not connected — the next action will connect'}
          </p>
          <nav>
            <button aria-current={tab === 'wifi'} onClick={() => setTab('wifi')}>
              wifi
            </button>
            <button aria-current={tab === 'update'} onClick={() => setTab('update')}>
              update
            </button>
          </nav>
          {tab === 'wifi' ? <Wifi /> : <Update />}
        </>
      )}
    </main>
  );
}
