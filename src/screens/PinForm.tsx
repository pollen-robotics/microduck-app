/**
 * Proving the duck is yours: its QR code, or the six digits behind it.
 *
 * **The QR on the label is the way in**, and nearly everybody should never
 * learn there is another. Where the phone has a camera this form is one
 * button, and a scanned code connects straight away — there is nothing left
 * to type.
 *
 * **The six digits are the backup**: since 0.18.8 a duck's PIN is the last
 * six digits of the serial printed on the same label, the way Reachy Mini
 * does it. They are one quiet tap away on a phone, and the whole form where
 * there is no camera to scan with (a desktop). Kept as a string throughout —
 * `042042` and `42042` are different PINs to `btd`, which compares the text.
 *
 * A setup code (`md1:…`) pasted into the same field is still accepted, for
 * whoever has one on the clipboard; the form never mentions it.
 *
 * **"Code", never "PIN" or "setup code"** in anything a person reads: they
 * scanned one thing off one label, and it is the code.
 */

import { useEffect, useState } from 'react';
import Scanner from './Scanner';
import { canScan, isSetupCode, setupCodeOf } from '../robot/api';
import ErrorNote from './ErrorNote';

type Props = {
  name: string;
  /** Shown above the buttons, e.g. after a refusal. */
  error?: string | null;
  busy: boolean;
  onSubmit: (pin: string) => void;
  onCancel: () => void;
};

export default function PinForm({ name, error, busy, onSubmit, onCancel }: Props) {
  const [pin, setPin] = useState('');
  /** Whether this device can scan at all; `null` until it has said. */
  const [scanAvailable, setScanAvailable] = useState<boolean | null>(null);
  const [scanning, setScanning] = useState(false);
  /** Typing the six digits, by choice or for want of a camera. */
  const [typing, setTyping] = useState(false);
  const ready = /^\d{6}$/.test(pin) || isSetupCode(pin);

  useEffect(() => {
    void canScan()
      .then(setScanAvailable)
      .catch(() => setScanAvailable(false));
  }, []);

  // Nothing to choose between until the device has said whether it scans.
  if (scanAvailable === null) return null;

  const scanner = scanning && (
    <Scanner
      onCode={(code) => {
        setScanning(false);
        setPin(code);
        onSubmit(code);
      }}
      onClose={() => setScanning(false)}
    />
  );

  if (scanAvailable && !typing) {
    return (
      <div className="pin-form">
        <p className="row-main">Scan the QR code on its label</p>
        <p className="row-sub">It proves {name} is yours, and connects straight away.</p>
        {error && <ErrorNote text={error} />}
        <button
          type="button"
          className="primary"
          onClick={() => setScanning(true)}
          disabled={busy}
        >
          {busy ? 'Connecting…' : 'Scan QR code'}
        </button>
        <button type="button" className="quiet" onClick={() => setTyping(true)} disabled={busy}>
          Type the 6-digit code instead
        </button>
        <button type="button" className="quiet" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        {scanner}
      </div>
    );
  }

  return (
    <form
      className="pin-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) onSubmit(setupCodeOf(pin) ?? pin);
      }}
    >
      <p className="row-main">Type its 6-digit code</p>
      <p className="row-sub">The last 6 digits of the serial number on {name}’s label.</p>
      <input
        className="pin"
        autoFocus
        inputMode="numeric"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={200}
        placeholder="6 digits"
        aria-label={`6-digit code for ${name}`}
        value={pin}
        disabled={busy}
        onChange={(e) => setPin(e.target.value.trim())}
      />
      {error && <ErrorNote text={error} />}
      <button type="submit" className="primary" disabled={!ready || busy}>
        {busy ? 'Connecting…' : 'Connect'}
      </button>
      {scanAvailable && (
        <button type="button" className="quiet" onClick={() => setTyping(false)} disabled={busy}>
          Scan the QR code instead
        </button>
      )}
      <button type="button" className="quiet" onClick={onCancel} disabled={busy}>
        Cancel
      </button>
      {scanner}
    </form>
  );
}
