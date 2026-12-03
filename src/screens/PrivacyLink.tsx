/**
 * A link to Pollen's data protection charter, whose section XI is this app's
 * privacy policy.
 *
 * **Google Play requires the policy to be reachable from inside the app**, not
 * only from the store listing, and its reviewer has no robot. So it is on the
 * first setup screen, the one screen everybody sees — a reviewer included,
 * since a phone with no known duck cannot leave it — and on Get help, which is
 * the one place the app sends anything to Pollen.
 */

import { useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import ErrorNote from './ErrorNote';
import { withDetail } from '../robot/say';

export const PRIVACY_URL = 'https://pollen-robotics.com/personal-data-protection-charter/';

export default function PrivacyLink() {
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setError(null);
    try {
      await openUrl(PRIVACY_URL);
    } catch (e) {
      setError(withDetail(`Could not open the browser. The policy is at ${PRIVACY_URL}`, e));
    }
  }

  return (
    <>
      <button className="link privacy-link" onClick={() => void open()}>
        Privacy policy
      </button>
      {error && <ErrorNote text={error} />}
    </>
  );
}
