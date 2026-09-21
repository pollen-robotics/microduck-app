/**
 * Everything you do to a robot once.
 *
 * **A menu rather than a scroll.** Wifi, the account, the release, the gaits,
 * the name, the daemons and the logs were five tabs and two sections of a
 * sixth, every one of them a thing somebody touches on the day they unbox the
 * duck and then never again. Side by side with the buttons that make it hop,
 * they made an app whose shape said all of this was equally important.
 *
 * Each row carries the answer it would otherwise take a tap to find — the
 * network it is on, who it belongs to, which release it runs — so the menu is
 * worth reading even when nothing needs changing. Opening one gives the whole
 * screen for it, unchanged from when it was a tab.
 */

import { useEffect, useState } from 'react';
import Account from './Account';
import Daemons from './Daemons';
import Gaits from './Gaits';
import LogsScreen from './Logs';
import Name from './Name';
import Update from './Update';
import Wifi from './Wifi';
import {
  accountStatus,
  netStatus,
  systemInfo,
  updateStatus,
} from '../robot/api';

/** The pages behind the rows. `null` is the menu itself. */
type Page = 'wifi' | 'account' | 'software' | 'gaits' | 'name' | 'daemons' | 'logs';

export default function Setup() {
  const [page, setPage] = useState<Page | null>(null);
  /** What each row says on its right. Read once; a row whose read failed simply
   *  says nothing rather than blocking the menu — the screen behind it will
   *  report the failure in its own words. */
  const [network, setNetwork] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [release, setRelease] = useState<string | null>(null);
  const [named, setNamed] = useState<string | null>(null);

  useEffect(() => {
    if (page !== null) return;
    void (async () => {
      // One at a time, as everywhere else: they share a write lock, and four at
      // once only queue behind each other while making a failure unattributable.
      try {
        setNetwork((await netStatus()).ssid);
      } catch {
        setNetwork(null);
      }
      try {
        setOwner((await accountStatus()).account?.username ?? 'nobody');
      } catch {
        setOwner(null);
      }
      try {
        const all = await updateStatus();
        setRelease((all.find((c) => c.component === 'daemon') ?? all[0])?.installed ?? null);
      } catch {
        setRelease(null);
      }
      try {
        setNamed((await systemInfo()).name);
      } catch {
        setNamed(null);
      }
    })();
  }, [page]);

  if (page !== null) {
    return (
      <>
        <button className="quiet back" onClick={() => setPage(null)}>
          ← set up
        </button>
        {page === 'wifi' && <Wifi />}
        {page === 'account' && <Account />}
        {page === 'software' && <Update />}
        {page === 'gaits' && <Gaits />}
        {page === 'name' && <Name />}
        {page === 'daemons' && <Daemons />}
        {page === 'logs' && <LogsScreen />}
      </>
    );
  }

  const rows: { page: Page; what: string; value: string | null }[] = [
    { page: 'wifi', what: 'wifi', value: network ?? 'not on a network' },
    { page: 'account', what: 'account', value: owner },
    { page: 'software', what: 'software', value: release },
    { page: 'gaits', what: 'gaits', value: 'what it walks with' },
    { page: 'name', what: 'its name', value: named },
    { page: 'daemons', what: 'daemons', value: 'and restarting it' },
    { page: 'logs', what: 'logs', value: null },
  ];

  return (
    <>
      <h2>set up</h2>
      <ul className="rows menu">
        {rows.map((row) => (
          <li key={row.page}>
            <button className="row" onClick={() => setPage(row.page)}>
              <span className="row-main">{row.what}</span>
              <span className="row-sub">{row.value ?? ''}</span>
              <span className="chev">›</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
