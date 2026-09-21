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
 *
 * **Going back to it means finding it first.** Resuming onto a robot that is
 * switched off gave a screen with the robot's name on it, seven tabs that all
 * fail, and a line promising the next action would connect. So the resume asks
 * the radio before it commits: the robot answers and the app opens on it, or it
 * does not and the app opens on the picker saying so. The robot stays
 * remembered through the second case — it is off, not disowned.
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
  type Advertised,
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
  /** The remembered robot being looked for, so the wait has its name on it. */
  const [looking, setLooking] = useState<string | null>(null);
  /** The remembered robot that did not answer, so the picker can say why it is
   *  the screen you are on. */
  const [absent, setAbsent] = useState<string | null>(null);
  /** What the sweep that failed to find it heard instead — the picker's list,
   *  already paid for. */
  const [nearby, setNearby] = useState<Advertised[] | null>(null);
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
        if (!known) return;
        const naming = known.name || known.address;
        setLooking(naming);
        // Try its address, insist on its serial. The serial check happens when
        // the robot first says who it is, in `system_info`; this one is only
        // whether anything is answering there at all.
        const resumed = await resumeRobot();
        if (resumed.state === 'opened') {
          setRobot({ name: known.name, address: known.address });
        } else {
          setAbsent(naming);
          setNearby(resumed.seen);
        }
      } catch {
        // The radio itself could not be asked — Bluetooth off, most likely.
        // The picker scans too and will say so in its own words.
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
    setAbsent(null);
    setTab('robot');
  }

  async function back() {
    // Deliberately leaving this robot means not opening on it next time.
    await forgetRobot();
    setRobot(null);
    setMtu(null);
  }

  // Named rather than blank: the wait is for a specific robot, and saying which
  // is the difference between a pause and a hang.
  if (restoring)
    return (
      <main>
        {looking && (
          <>
            <h1>{looking}</h1>
            <p className="sub link-connecting">looking for it…</p>
          </>
        )}
      </main>
    );

  return (
    <main>
      {robot === null ? (
        <Robots
          absent={absent}
          initial={nearby}
          onPicked={(r) => void pick({ name: r.name, address: r.address })}
        />
      ) : (
        <>
          <button className="quiet back" onClick={() => void back()}>
            ← robots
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
