/**
 * **"There is a new version of the app"**: a popup on My ducks, whose button
 * opens the app's page in the App Store or Google Play.
 *
 * Only on My ducks, so it never lands over a duck being driven or set up. At
 * most once a launch, and "Not now" keeps it quiet until the next version. A
 * version too old to be supported is told so on every launch, and can still
 * be closed: the duck may be all this phone can reach right now.
 */

import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import ErrorNote from './ErrorNote';
import { useBack } from '../robot/backButton';
import { findAppUpdate, platformOf, skipAppUpdate, type AppUpdate as Update } from '../robot/appUpdate';
import { withDetail } from '../robot/say';
import { MOCK, MOCK_APP } from '../devmock';

/** Closed once, it stays closed until the app is started again. */
let closed = false;

async function look(): Promise<Update | null> {
  if (MOCK)
    return MOCK_APP
      ? { version: '9.0.0', url: 'https://apps.apple.com/', store: 'App Store', required: MOCK_APP === 'required' }
      : null;
  const platform = platformOf(navigator.userAgent, navigator.maxTouchPoints);
  return platform && findAppUpdate(platform, await getVersion());
}

export default function AppUpdate() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (closed) return;
    let gone = false;
    look()
      .then((found) => !gone && setUpdate(found))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);

  function close() {
    closed = true;
    setUpdate(null);
  }

  function notNow() {
    if (update && !update.required) skipAppUpdate(update.version);
    close();
  }

  useBack(update ? notNow : null, 2);

  if (!update) return null;

  async function open({ url, store }: Update) {
    setError(null);
    try {
      await openUrl(url);
      close();
    } catch (e) {
      setError(withDetail(`Could not open ${store}. Look for microduck there.`, e));
    }
  }

  return (
    <div className="land-veil upright" onClick={notNow}>
      <div
        className="land-ask"
        role="dialog"
        aria-modal
        aria-labelledby="app-update-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="app-update-title">{update.required ? 'Time to update the app' : 'New app version'}</h2>
        <p>
          {update.required
            ? `This version of microduck is no longer supported, and may not work with your duck. Version ${update.version} is on ${storeName(update.store)}.`
            : `microduck ${update.version} is on ${storeName(update.store)}.`}
        </p>
        {error && <ErrorNote text={error} />}
        <div className="land-ask-row">
          <button className="primary" onClick={() => void open(update)}>
            Update
          </button>
          <button className="quiet" onClick={notNow}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}

const storeName = (store: string) => (store === 'App Store' ? 'the App Store' : store);
