/**
 * Asking for a robot's PIN.
 *
 * **Six digits, read off the robot's label**: since 0.18.8 a robot's PIN
 * defaults to the last six digits of the serial printed there, the way Reachy
 * Mini does it. A board with nothing to read it from keeps `000000`.
 *
 * Kept as a string throughout — `042042` and `42042` are different PINs to
 * `btd`, which compares the text.
 *
 * **Or a setup code**, `md1:…`, for a robot in secure mode: pasted, or read
 * off its label's QR on a phone. A scanned code connects straight away — there
 * is nothing left to type.
 */

import { useEffect, useState } from 'react';
import Scanner from './Scanner';
import { canScan, isSetupCode, setupCodeOf } from '../robot/api';
import ErrorNote from './ErrorNote';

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
  const [scanAvailable, setScanAvailable] = useState(false);
  const [scanning, setScanning] = useState(false);
  const ready = /^\d{6}$/.test(pin) || isSetupCode(pin);

  useEffect(() => {
    void canScan()
      .then(setScanAvailable)
      .catch(() => setScanAvailable(false));
  }, []);

  return (
    <form
      className="pin-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) onSubmit(setupCodeOf(pin) ?? pin);
      }}
    >
      <p className="row-main">Access code for {name}</p>
      <p className="row-sub">
        Enter the six-digit PIN, or {scanAvailable ? 'scan or paste' : 'paste'} the setup code on this robot’s label.
      </p>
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
      {scanAvailable && (
        <button type="button" className="quiet" onClick={() => setScanning(true)} disabled={busy}>
          Scan QR code
        </button>
      )}
      {scanning && (
        <Scanner
          onCode={(code) => {
            setScanning(false);
            setPin(code);
            onSubmit(code);
          }}
          onClose={() => setScanning(false)}
        />
      )}
      {error && <ErrorNote text={error} />}
      <button type="submit" className="primary" disabled={!ready || busy}>
        {busy ? 'Connecting…' : 'Connect'}
      </button>
      <button type="button" className="quiet" onClick={onCancel} disabled={busy}>
        Cancel
      </button>
    </form>
  );
}
