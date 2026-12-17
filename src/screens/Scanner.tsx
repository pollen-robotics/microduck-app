/**
 * Reading a robot's setup-code QR with the phone's camera — or from a photo
 * already on the phone.
 *
 * **Windowed**, which is the plugin's mode where the camera is drawn *under*
 * a transparent page. The other mode draws it *over* the page with no way out
 * but a successful read, so a phone pointed at nothing would be stuck. Here
 * the page goes transparent (`html.scanning` in `App.css`) and this overlay —
 * a frame and a Cancel button — is all that stays visible.
 *
 * Only a setup code ends the scan. Any other QR says so and keeps the camera
 * open, because the label is the only QR anybody is pointing at here and a
 * shop receipt in the frame is not a reason to start over.
 *
 * **A photo is the other way in**: a screenshot somebody was sent, or a picture
 * of a label on a duck that is not in the room. The plugin only reads the live
 * camera, so the picture comes from a plain `<input type="file">` — the system
 * photo picker on both iOS and Android — and is decoded here with `jsqr`. The
 * camera is stopped while the picker is up (on Android the picker is another
 * activity, and a preview left running under it is the plugin's to get wrong)
 * and started again if the photo was not a setup code. It is also offered when
 * camera access is off, which is exactly when it is most useful.
 */

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import jsQR from 'jsqr';
import {
  cancel,
  checkPermissions,
  Format,
  openAppSettings,
  requestPermissions,
  scan,
} from '@tauri-apps/plugin-barcode-scanner';
import { useBack } from '../robot/backButton';
import { setupCodeOf } from '../robot/api';
import { wifiQrOf } from '../robot/wifiQr';
import ErrorNote from './ErrorNote';
import { withDetail } from '../robot/say';

type Props = {
  /** A setup code was read (or, for `wifi`, the text of a Wi-Fi QR code).
   *  The caller closes the scanner. */
  onCode: (code: string) => void;
  onClose: () => void;
  /** What it is reading: a duck's setup code (the default), or a network's
   *  Wi-Fi QR code. */
  kind?: 'duck' | 'wifi';
};

type Phase = 'asking' | 'scanning' | 'denied' | 'photo';

/** What the last read found that was not a setup code. */
type Miss = 'camera-other' | 'photo-other' | 'photo-none';

/** Longest side a photo is decoded at, px. A phone photo is 4000 px or more,
 *  which is slow to scan for nothing: a label QR that fills any reasonable
 *  part of the frame is still hundreds of pixels across at this size. */
const DECODE_MAX = 1600;

export default function Scanner({ onCode, onClose, kind = 'duck' }: Props) {
  /** The code this scanner is for, in the text read, or null. */
  const codeIn = (text: string) =>
    kind === 'wifi' ? (wifiQrOf(text) ? text.trim() : null) : setupCodeOf(text.trim());
  const [phase, setPhase] = useState<Phase>('asking');
  // Android's back closes the camera, as Cancel does.
  useBack(onClose, 2);
  const [miss, setMiss] = useState<Miss | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  /** `phase` for the listeners registered once at mount. */
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  /** Mounted, and which camera run is current: stopping one for the photo
   *  picker and starting another must not leave the first one's loop
   *  believing it still owns the screen. */
  const live = useRef(true);
  const run = useRef(0);
  /** Camera permission as last known, so a photo that fails returns to the
   *  camera only when there is one to return to. */
  const granted = useRef(false);

  function stopCamera() {
    run.current++;
    document.documentElement.classList.remove('scanning');
    void cancel().catch(() => {});
  }

  async function startCamera() {
    const mine = ++run.current;
    const current = () => live.current && run.current === mine;
    try {
      document.documentElement.classList.add('scanning');
      setPhase('scanning');
      while (current()) {
        const { content } = await scan({ windowed: true, formats: [Format.QRCode] });
        if (!current()) return;
        const code = codeIn(content);
        if (code) {
          onCode(code);
          return;
        }
        setMiss('camera-other');
      }
    } catch (e) {
      // Cancelling rejects the pending scan; that is this run being stopped,
      // not an error worth showing.
      if (current()) setError(withDetail('The camera stopped before it read a code. Try again, or choose a photo.', e));
    }
  }

  useEffect(() => {
    // Checked after every await: StrictMode mounts this twice in development,
    // and Cancel can unmount it at any point.
    // The run counter, not just `live`: StrictMode's second mount sets `live`
    // back to true, and the first mount's checks must still see they are stale.
    live.current = true;
    const mine = run.current;
    const current = () => live.current && run.current === mine;
    void (async () => {
      try {
        let state = await checkPermissions();
        if (!current()) return;
        if (state !== 'granted') state = await requestPermissions();
        if (!current()) return;
        if (state !== 'granted') {
          setPhase('denied');
          return;
        }
        granted.current = true;
        await startCamera();
      } catch (e) {
        if (current()) setError(withDetail('Could not start the camera. Check microduck is allowed to use it in the phone\'s settings.', e));
      }
    })();
    // Dismissing the picker fires `cancel` on the input where the webview
    // supports it — and React only wires `onCancel` up for `<dialog>`. Where it
    // is not fired, the overlay stays on the photo hint, where Choose a photo
    // and Cancel both still work.
    const input = file.current;
    const dismissed = () => afterPhoto();
    input?.addEventListener('cancel', dismissed);
    return () => {
      input?.removeEventListener('cancel', dismissed);
      live.current = false;
      stopCamera();
    };
  }, []);

  function pickPhoto() {
    // `click()` inside the tap, synchronously: a picker opened after an await
    // is no longer the user's gesture and the webview may refuse it.
    if (phase === 'scanning') stopCamera();
    setPhase('photo');
    setError(null);
    file.current?.click();
  }

  /** Back to wherever the picker was opened from. */
  function afterPhoto() {
    if (!live.current || phaseRef.current !== 'photo') return;
    if (granted.current) void startCamera();
    else setPhase('denied');
  }

  async function readPhoto(picked: File | undefined) {
    if (!picked) {
      afterPhoto();
      return;
    }
    try {
      const content = await decodeImage(picked);
      if (!live.current) return;
      const code = content ? codeIn(content) : null;
      if (code) {
        onCode(code);
        return;
      }
      setMiss(content ? 'photo-other' : 'photo-none');
    } catch (e) {
      if (live.current) setError(withDetail('Could not read that photo. Try another one.', e));
    }
    afterPhoto();
  }

  const hint =
    kind === 'wifi'
      ? miss === 'photo-none'
        ? 'No QR code found in that photo. Try one where the code is sharp and fills more of the picture.'
        : miss === 'photo-other' || miss === 'camera-other'
          ? 'That QR code is not a Wi-Fi one. Look for the code on the router, or a phone’s Share Wi-Fi screen.'
          : phase === 'denied'
            ? 'Camera access is off for microduck. Allow it in Settings to scan, or choose a photo of the QR code instead.'
            : phase === 'photo'
              ? 'Choose a photo of the Wi-Fi QR code.'
              : 'Point the camera at the Wi-Fi QR code: on the router, or a phone’s Share Wi-Fi screen.'
      : miss === 'photo-none'
      ? 'No QR code found in that photo. Try one where the code is sharp and fills more of the picture.'
      : miss === 'photo-other'
        ? 'The QR code in that photo is not a duck’s. Choose a photo of the one on its label.'
        : phase === 'denied'
          ? 'Camera access is off for microduck. Allow it in Settings to scan, or choose a photo of the QR code instead.'
          : phase === 'photo'
            ? 'Choose a photo of the QR code on your duck’s label.'
            : miss === 'camera-other'
              ? 'That QR code is not a duck’s. Point at the one on its label.'
              : 'Point the camera at the QR code on your duck’s label.';

  return createPortal(
    <div className={`scanner ${phase}`}>
      {phase === 'scanning' && <div className="scanner-frame" aria-hidden />}
      <p className="scanner-hint">{hint}</p>
      {error && <ErrorNote text={error} />}
      {phase === 'denied' && (
        <button className="primary" onClick={() => void openAppSettings()}>
          Open Settings
        </button>
      )}
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // Cleared so choosing the same photo again still fires `change`.
          e.target.value = '';
          void readPhoto(picked);
        }}
      />
      {phase !== 'asking' && (
        <button className="quiet scanner-photo" onClick={pickPhoto}>
          Choose a photo
        </button>
      )}
      <button className="quiet scanner-cancel" onClick={onClose}>
        Cancel
      </button>
    </div>,
    document.body,
  );
}

/** The text of the first QR code in an image, or null if there is none. */
export async function decodeImage(blob: Blob): Promise<string | null> {
  // `createImageBitmap` honours EXIF orientation by default in current
  // webviews, and jsQR finds a code at any rotation anyway.
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, DECODE_MAX / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Could not read the photo.');
    context.drawImage(bitmap, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    return jsQR(data, width, height)?.data ?? null;
  } finally {
    bitmap.close();
  }
}
