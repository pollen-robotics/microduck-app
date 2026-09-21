/**
 * What to call it.
 *
 * Small enough to have felt like a detail on a bigger screen, and it is not
 * one: three robots in a list all called `duck-c51b` is the problem the app
 * has before it has any other.
 */

import { useEffect, useState } from 'react';
import { setName, systemInfo, type SystemInfo } from '../robot/api';

export default function Name() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [naming, setNaming] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void systemInfo()
      .then((read) => {
        setInfo(read);
        setNaming(read.name);
      })
      .catch((e) => setError(String(e)));
  }, []);

  async function rename() {
    setBusy(true);
    setError(null);
    try {
      // The robot stores a trimmed version and says so, so the reply is what
      // gets shown — echoing the input would show a name it does not have.
      const stored = await setName(naming.trim());
      setInfo((was) => (was ? { ...was, name: stored.name } : was));
      setNaming(stored.name);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2>its name</h2>
      {info && <p className="robot">{info.name}</p>}
      <p className="sub">
        Three robots in a list all have names like <code>duck-c51b</code>, and
        none of them says which one is in front of you. Calling yours something
        is the cheapest fix there is.
      </p>
      <input
        value={naming}
        maxLength={40}
        placeholder="what to call it"
        onChange={(e) => setNaming(e.target.value)}
      />
      <button
        disabled={busy || naming.trim().length === 0 || naming.trim() === info?.name}
        onClick={() => void rename()}
      >
        {busy ? 'renaming…' : 'Rename'}
      </button>
      {error && <p className="error">{error}</p>}
      <p className="sub">
        The name in a scan list follows within a few seconds — the robot
        re-reads it rather than being told.
      </p>
    </>
  );
}
