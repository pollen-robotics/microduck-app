/**
 * Get help: send Pollen Robotics a report of this duck.
 *
 * The person says what is wrong; the app reads the duck's own side — health,
 * services, software, wifi, vet book, policies, gamepads, recent logs — over
 * Bluetooth
 * (`robot/report.ts`) and sends both to the microduck reports drop box, which
 * answers with a short ID. Nothing answers the report automatically yet: the ID
 * is what the person quotes when they ask for help, and what the team looks
 * the report up by.
 *
 * **Says what is in it before it goes.** It holds the duck's name, serial,
 * wifi network and address, and logs; the line under the button says so, and
 * nothing is read or sent until the button is pressed.
 */

import { useState } from 'react';
import { buildReport, sendReport } from '../robot/report';
import ErrorNote from './ErrorNote';

type Phase =
  | { at: 'idle' }
  | { at: 'working'; step: string }
  | { at: 'sent'; id: string; missing: number }
  | { at: 'failed'; error: string };

export default function Help() {
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });

  async function send() {
    setPhase({ at: 'working', step: 'Starting…' });
    try {
      const report = await buildReport(note, (step) => setPhase({ at: 'working', step }));
      setPhase({ at: 'working', step: 'Sending…' });
      const id = await sendReport(report);
      setPhase({ at: 'sent', id, missing: Object.keys(report.errors).length });
    } catch (e) {
      setPhase({ at: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (phase.at === 'sent')
    return (
      <div className="help">
        <h1>Report sent</h1>
        <p className="sub">Quote this when you ask Pollen Robotics for help:</p>
        <p className="help-id">{phase.id}</p>
        {phase.missing > 0 && (
          <p className="help-small">
            The duck could not answer {phase.missing} of the questions; that is in the report too.
          </p>
        )}
        <button className="secondary" onClick={() => setPhase({ at: 'idle' })}>
          Done
        </button>
      </div>
    );

  const busy = phase.at === 'working';

  return (
    <div className="help">
      <h1>Get help</h1>
      <p className="sub">
        Something not right? Send Pollen Robotics a report: what you see, and what your duck says
        about itself.
      </p>

      <label className="help-label" htmlFor="help-note">
        What is it doing wrong?
      </label>
      <textarea
        id="help-note"
        className="help-note"
        rows={3}
        maxLength={1000}
        value={note}
        placeholder="“It falls to the left when it walks”"
        onChange={(e) => setNote(e.target.value)}
        disabled={busy}
      />

      <button className="primary" disabled={busy} onClick={() => void send()}>
        {busy ? phase.step : 'Send a report'}
      </button>
      {phase.at === 'failed' && <ErrorNote text={phase.error} />}

      <p className="help-small">
        The report holds your duck’s name and serial, its health, its vet book, its policies and
        gamepads, its wifi network and address, and its recent logs. It does not hold your Hugging Face account. Only the
        Pollen Robotics team can read it.
      </p>
    </div>
  );
}
