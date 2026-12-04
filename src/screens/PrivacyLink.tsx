/**
 * Links to Pollen's data protection charter, whose section XI is this app's
 * privacy policy.
 *
 * **Google Play requires the policy to be reachable from inside the app**, not
 * only from the store listing, and its reviewer has no robot. So it is at the
 * foot of the first setup screen, the one screen everybody sees — a reviewer
 * included, since a phone with no known duck cannot leave it — and in the
 * sentence on Get help that says what a report holds, that being the one place
 * the app sends anything to Pollen.
 */

import { useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import ErrorNote from './ErrorNote';
import { withDetail } from '../robot/say';

export const PRIVACY_URL = 'https://pollen-robotics.com/personal-data-protection-charter/';

/**
 * Opening the policy, and why it could not be opened. A hook rather than only
 * a component so the link can sit inside a sentence while the error, which is
 * a block, goes after it.
 */
export function usePrivacyPolicy() {
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setError(null);
    try {
      await openUrl(PRIVACY_URL);
    } catch (e) {
      setError(withDetail(`Could not open the browser. The policy is at ${PRIVACY_URL}`, e));
    }
  }

  return { open: () => void open(), error };
}

/** The policy on a line of its own, as a screen's footer. */
export default function PrivacyLink() {
  const { open, error } = usePrivacyPolicy();
  return (
    <>
      <button className="link privacy-link" onClick={open}>
        Privacy policy
      </button>
      {error && <ErrorNote text={error} />}
    </>
  );
}
