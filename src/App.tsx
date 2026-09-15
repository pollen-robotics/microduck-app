/**
 * The screens, and the thing underneath them.
 *
 * Two jobs. The link banner is the visible half of `mobile-app.md` §4 — the
 * session reconnects and re-authenticates without being asked, and what a
 * screen owes the user is not a retry button but the knowledge that the app is
 * doing something rather than hung.
 *
 * And this is where a remembered robot is resumed. `app-path-design.md` §8.2:
 * once a robot has been connected to once, the app should go straight back to
 * it and show whatever the owner called it — so opening on a scan, to somebody
 * who owns one robot, is a spinner where a name should be.
 */

import { useEffect, useState } from 'react';
import Account from './screens/Account';
import Gaits from './screens/Gaits';
import HealthScreen from './screens/Health';
import LogsScreen from './screens/Logs';
import Robots from './screens/Robots';
import Teleop from './screens/Teleop';
import Update from './screens/Update';
import Wifi from './screens/Wifi';
import {
  forgetRobot,
  linkMtu,
  onLinkState,
  rememberedRobot,
  resumeRobot,
  robotGreeting,
  selectRobot,
  type Greeting,
  type LinkState,
} from './robot/api';
import './App.css';

const TABS = ['robot', 'drive', 'moves', 'wifi', 'update', 'logs', 'account'] as const;
type Tab = (typeof TABS)[number];

/** Whichever robot the app is pointed at, however it got there. */
type Chosen = { name: string; address: string };

export default function App() {
  const [robot, setRobot] = useState<Chosen | null>(null);
  // Until the remembered robot has been read, showing the picker would be a
  // flash of the wrong screen for anybody who has one.
  const [restoring, setRestoring] = useState(true);
  const [tab, setTab] = useState<Tab>('robot');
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
    void (async () => {
      try {
        const known = await rememberedRobot();
        if (known) {
          // Try its address, insist on its serial. The check happens when the
          // robot first says who it is, in `system_info`.
          await resumeRobot();
          setRobot({ name: known.name, address: known.address });
        }
      } finally {
        setRestoring(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (link === 'up') {
      void linkMtu().then(setMtu);
      void robotGreeting().then(setGreeting);
    }
  }, [link]);

  async function pick(chosen: Chosen) {
    await selectRobot(chosen.address);
    setRobot(chosen);
    setTab('robot');
  }

  async function back() {
    // Deliberately leaving this robot means not opening on it next time.
    await forgetRobot();
    setRobot(null);
    setMtu(null);
  }

  if (restoring) return <main />;

  return (
    <main>
      {robot === null ? (
        <Robots onPicked={(r) => void pick({ name: r.name, address: r.address })} />
      ) : (
        <>
          <button className="quiet back" onClick={() => void back()}>
            ← robots
          </button>
          <h1>{robot.name || robot.address}</h1>
          <p className={`sub link-${link}`}>
            {link === 'up' && `connected${mtu ? ` · mtu ${mtu}` : ''}`}
            {link === 'connecting' && 'connecting…'}
            {link === 'down' && 'not connected — the next action will connect'}
          </p>
          {/* **Says so, and does nothing else.** §3: a version difference means
              the two were not built together, not that anything has stopped
              working — and refusing here would refuse calls the robot would
              have answered, on the transport that exists for fixing exactly
              that. A method that really is missing names itself when reached. */}
          {greeting && greeting.api_version !== greeting.expected && (
            <p className="sub warn">
              This robot speaks API v{greeting.api_version} and the app was built
              for v{greeting.expected}. Everything here still works; a feature
              one of them does not have will say so when you use it.
            </p>
          )}
          <nav>
            {TABS.map((name) => (
              <button key={name} aria-current={tab === name} onClick={() => setTab(name)}>
                {name}
              </button>
            ))}
          </nav>
          {tab === 'robot' && <HealthScreen />}
          {tab === 'wifi' && <Wifi />}
          {tab === 'drive' && <Teleop />}
          {tab === 'moves' && <Gaits />}
          {tab === 'update' && <Update />}
          {tab === 'logs' && <LogsScreen />}
          {tab === 'account' && <Account />}
        </>
      )}
    </main>
  );
}
