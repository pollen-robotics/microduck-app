/**
 * Asking for a robot's PIN.
 *
 * **Six digits, read off the robot's label**: since 0.18.8 a robot's PIN
 * defaults to the last six digits of the serial printed there, the way Reachy
 * Mini does it. A board with nothing to read it from keeps `000000`.
 *
 * Kept as a string throughout — `042042` and `42042` are different PINs to
 * `btd`, which compares the text.
 */

import { useState } from 'react';

type Props = {
  name: string;
  /** Shown above the field, e.g. after a refusal. */
  error?: string | null;
  busy: boolean;
  onSubmit: (pin: string) => void;
  onCancel: () => void;
};

export default function PinForm({ name, error, busy, onSubmit, onCancel }: Props) {
  const [pin, setPin] = useState('');
  const ready = /^\d{6}$/.test(pin) || /^md1:[A-Za-z0-9._-]{1,128}:[0-9a-fA-F]{64}$/.test(pin);

  return (
    <form
      className="pin-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) onSubmit(pin);
      }}
    >
      <p className="row-main">Access code for {name}</p>
      <p className="row-sub">Enter the six-digit PIN or paste the development setup code printed for this robot.</p>
      <input
        className="pin"
        autoFocus
        inputMode="text"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={200}
        placeholder="PIN or md1 setup code"
        aria-label={`Access code for ${name}`}
        value={pin}
        disabled={busy}
        onChange={(e) => setPin(e.target.value.trim())}
      />
      {error && <p className="error">{error}</p>}
      <button type="submit" className="primary" disabled={!ready || busy}>
        {busy ? 'Connecting…' : 'Connect'}
      </button>
      <button type="button" className="quiet" onClick={onCancel} disabled={busy}>
        Cancel
      </button>
    </form>
  );
}
