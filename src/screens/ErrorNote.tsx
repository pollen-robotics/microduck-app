/**
 * An error, as a sentence first.
 *
 * **What to do, then — on a tap — what happened.** The Rust side sends an
 * error as a sentence, optionally followed by a blank line and the words it
 * replaced: a Bluetooth stack's, a timeout naming the method, the robot's own
 * (`src-tauri/src/say.rs`). Somebody holding a duck reads the first part;
 * somebody filing the bug opens Details and copies the rest.
 */

import { useState } from 'react';
import { splitError } from '../robot/say';

export default function ErrorNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const { sentence, detail } = splitError(text);
  return (
    <div className="error-note">
      <p className="error">{sentence}</p>
      {detail &&
        (open ? (
          <pre className="error-detail">{detail}</pre>
        ) : (
          <button type="button" className="link error-more" onClick={() => setOpen(true)}>
            Details
          </button>
        ))}
    </div>
  );
}
