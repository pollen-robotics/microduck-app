/**
 * The duck's profile: reached by tapping its head on the home screen.
 *
 * The head, the name and its battery on top; then the two
 * things that are *about* this duck rather than for playing with it — its vet
 * book, the photos it took and its health — as long buttons, one under the
 * other; and Settings, where the machinery is (wifi, name, account, volume,
 * software, gamepad).
 *
 */

import { useEffect, useState } from 'react';
import { robotHealth, systemInfo } from '../robot/api';
import type { PhotoWatch } from '../robot/photos';
import DuckMark from './DuckMark';

export default function Profile({
  name,
  photos,
  onPhotos,
  onHealth,
  onVetbook,
  onSettings,
  onHelp,
}: {
  /** The name the app knows it by, until the duck says its own. */
  name: string;
  photos: PhotoWatch;
  onPhotos: () => void;
  onHealth: () => void;
  /** The vet book (`VetBook.tsx`). */
  onVetbook: () => void;
  onSettings: () => void;
  /** Get help (`Help.tsx`): send a report of this duck. */
  onHelp: () => void;
}) {
  const [named, setNamed] = useState<string | null>(null);
  const [battery, setBattery] = useState<number | null>(null);

  useEffect(() => {
    void (async () => {
      // One at a time: one characteristic, one write lock.
      try {
        setNamed((await systemInfo()).name);
      } catch {
        setNamed(null);
      }
      try {
        setBattery((await robotHealth()).battery?.percent ?? null);
      } catch {
        setBattery(null);
      }
    })();
  }, []);

  const facts = battery !== null ? `${Math.round(battery)}% battery` : '';

  return (
    <div className="profile">
      <header className="profile-head">
        <DuckMark big />
        <div>
          <h1>{named ?? name}</h1>
          <p className="profile-facts">{facts || ' '}</p>
        </div>
      </header>

      <div className="profile-tiles">
        <button className="profile-tile lilac" onClick={onVetbook}>
          <span className="profile-what">Vet book</span>
          <span className="profile-sub">its check-ups and care</span>
        </button>
        <button className="profile-tile cyan" onClick={onPhotos}>
          <span className="profile-what">Photos</span>
          <span className="profile-sub">
            {photos.tooOld
              ? 'update the duck to see them'
              : photos.unseen > 0
                ? `${photos.unseen} new`
                : photos.photos
                  ? `${photos.photos.length} on the duck`
                  : 'what it shot for you'}
          </span>
        </button>
        <button className="profile-tile pink" onClick={onHealth}>
          <span className="profile-what">Health</span>
          <span className="profile-sub">battery, motors, sensors</span>
        </button>
      </div>

      <button className="row profile-settings" onClick={onSettings}>
        <span className="row-main">Settings</span>
        <span className="row-sub">wifi, name, volume, software, gamepad</span>
        <span className="chev" aria-hidden>
          ›
        </span>
      </button>

      <button className="row profile-settings" onClick={onHelp}>
        <span className="row-main">Get help</span>
        <span className="row-sub">something not right? send us a report</span>
        <span className="chev" aria-hidden>
          ›
        </span>
      </button>
    </div>
  );
}
