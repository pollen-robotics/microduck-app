/**
 * What the setup wizard asked, asked again: wifi, the name, the account.
 *
 * **The wizard's own steps, not copies of them.** Each of the three can be
 * skipped or answered "later" on the first day, and before this screen there
 * was no later: a duck set up without wifi showed a greyed-out Drive and the
 * only way to put it on a network was to forget it and set it up again. So
 * each row opens the very step the wizard showed (`WifiStep`, `NameStep`,
 * `Account`), in its `settings` mode — no way past it, since leaving is the
 * back button, and a finish that says Done rather than Continue.
 *
 * Each row carries its current answer, so the menu says what it is set to
 * before anybody taps. A read that fails leaves its row blank rather than
 * blocking the others; the step behind it reports the failure in its words.
 */

import { useEffect, useState } from 'react';
import Account from './Account';
import { NameStep, WifiStep } from './Wizard';
import { accountStatus, netStatus, systemInfo } from '../robot/api';

export type SettingsPage = 'wifi' | 'name' | 'account';

/** The menu. */
export function SettingsMenu({ onOpen }: { onOpen: (page: SettingsPage) => void }) {
  const [network, setNetwork] = useState<string | null>(null);
  const [named, setNamed] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      // One at a time, as everywhere else: one characteristic, one write lock.
      try {
        const net = await netStatus();
        setNetwork(net.ip4 ? (net.ssid ?? 'connected') : 'not connected');
      } catch {
        setNetwork(null);
      }
      try {
        setNamed((await systemInfo()).name);
      } catch {
        setNamed(null);
      }
      try {
        const now = await accountStatus();
        setOwner(now.account ? now.account.username : 'not signed in');
      } catch {
        setOwner(null);
      }
    })();
  }, []);

  const rows: { page: SettingsPage; what: string; value: string | null }[] = [
    { page: 'wifi', what: 'Wifi', value: network },
    { page: 'name', what: 'Name', value: named },
    { page: 'account', what: 'Hugging Face account', value: owner },
  ];

  return (
    <>
      <h1>Settings</h1>
      <ul className="rows menu">
        {rows.map((row) => (
          <li key={row.page}>
            <button className="row" onClick={() => onOpen(row.page)}>
              <span className="row-main">{row.what}</span>
              <span className="row-sub">{row.value ?? ' '}</span>
              <span className="chev" aria-hidden>
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** One of the three, full screen. `onDone` is where finishing goes back to;
 *  `onRenamed` carries a new name up to the header that shows it. */
export function SettingsStep({
  page,
  current,
  onDone,
  onRenamed,
}: {
  page: SettingsPage;
  current: string;
  onDone: () => void;
  onRenamed: (name: string) => void;
}) {
  return (
    <div className="wizard">
      {page === 'wifi' && <WifiStep mode="settings" onDone={onDone} />}
      {page === 'name' && (
        <NameStep
          mode="settings"
          current={current}
          onDone={(name) => {
            onRenamed(name);
            onDone();
          }}
        />
      )}
      {page === 'account' && (
        <>
          <h1>Hugging Face account</h1>
          <p className="sub">
            Signed in, your duck can be reached from anywhere and shared.
          </p>
          <Account />
        </>
      )}
    </div>
  );
}
