/**
 * Which version of the app this is, for somebody asked "what are you running?".
 *
 * At the foot of Get help, and of the first setup screen, since a phone with no
 * duck yet has no way to Get help. It says "App version" because a duck has a
 * version of its own (`Software.tsx`).
 */

import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';

export default function AppVersion() {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion, () => {});
  }, []);

  return version && <span className="app-version">App version {version}</span>;
}
