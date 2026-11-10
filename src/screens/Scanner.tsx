/**
 * Reading a robot's setup-code QR with the phone's camera.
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
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  cancel,
  checkPermissions,
  Format,
  openAppSettings,
  requestPermissions,
  scan,
} from '@tauri-apps/plugin-barcode-scanner';
import { setupCodeOf } from '../robot/api';

type Props = {
  /** A setup code was read. The caller closes the scanner. */
  onCode: (code: string) => void;
  onClose: () => void;
};

export default function Scanner({ onCode, onClose }: Props) {
  const [phase, setPhase] = useState<'asking' | 'scanning' | 'denied'>('asking');
  const [wrong, setWrong] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Checked after every await: StrictMode mounts this twice in development,
    // and Cancel can unmount it at any point.
    let live = true;
    void (async () => {
      try {
        let state = await checkPermissions();
        if (!live) return;
        if (state !== 'granted') state = await requestPermissions();
        if (!live) return;
        if (state !== 'granted') {
          setPhase('denied');
          return;
        }
        document.documentElement.classList.add('scanning');
        setPhase('scanning');
        while (live) {
          const { content } = await scan({ windowed: true, formats: [Format.QRCode] });
          if (!live) return;
          const code = setupCodeOf(content.trim());
          if (code) {
            onCode(code);
            return;
          }
          setWrong(true);
        }
      } catch (e) {
        // Cancelling rejects the pending scan; that is this component going
        // away, not an error worth showing.
        if (live) setError(String(e));
      }
    })();
    return () => {
      live = false;
      document.documentElement.classList.remove('scanning');
      void cancel().catch(() => {});
    };
  }, []);

  const hint =
    phase === 'denied'
      ? 'Camera access is off for microduck. Allow it in Settings to scan, or paste the code instead.'
      : wrong
        ? 'That is not a duck setup code. Point at the QR on its label.'
        : 'Point the camera at the QR code on your duck’s label.';

  return createPortal(
    <div className={`scanner ${phase}`}>
      {phase === 'scanning' && <div className="scanner-frame" aria-hidden />}
      <p className="scanner-hint">{hint}</p>
      {error && <p className="error">{error}</p>}
      {phase === 'denied' && (
        <button className="primary" onClick={() => void openAppSettings()}>
          Open Settings
        </button>
      )}
      <button className="quiet scanner-cancel" onClick={onClose}>
        Cancel
      </button>
    </div>,
    document.body,
  );
}
