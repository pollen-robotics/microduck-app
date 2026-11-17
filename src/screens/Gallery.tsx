/**
 * The photos the duck took, on the phone.
 *
 * **Previews first, one at a time.** Everything here comes over Bluetooth, a
 * 16 KiB chunk a call. A preview is about one chunk, so the grid fills in a
 * second a tile, newest first; a whole photo is tens of chunks — some seconds
 * to half a minute — so it is fetched only when somebody opens it, and the
 * preview stands in, scaled up, until it lands. The preview queue pauses while
 * a photo is open, so the one being looked at is the one the radio is
 * spending its time on.
 *
 * **What has been fetched is kept on the phone** (`src-tauri/src/photos.rs`),
 * so a second visit is instant and needs no radio.
 *
 * **Keeping a photo for good is the phone's own job, and how depends on it.**
 * Android's WebView has neither `navigator.share` nor a long-press "save
 * image" on a `data:` picture, so there it is native (`tauri-plugin-duck-bond`):
 * Save to gallery puts it in Pictures/MicroDuck, Share opens the share sheet.
 * Elsewhere the web share sheet, where the webview has one.
 */

import { useEffect, useRef, useState } from 'react';
import {
  onPhotoProgress,
  photoDelete,
  photoFetch,
  photoNative,
  photoSave,
  photoShare,
  type Photo,
  type PhotoProgress,
} from '../robot/api';
import { takenAt, type PhotoWatch } from '../robot/photos';
import ErrorNote from './ErrorNote';

/** Previews fetched this run, by name: the IPC is cheap, but not free, and
 *  coming back to the grid should not flicker. */
const previews = new Map<string, string>();

export default function Gallery({
  watch,
  open: initial,
}: {
  watch: PhotoWatch;
  /** A photo to open straight away — the one the arrival banner was about. */
  open?: string;
}) {
  const { photos, tooOld, error, markSeen } = watch;
  const [open, setOpen] = useState<Photo | null>(null);
  const [, redraw] = useState(0);
  const opened = useRef(false);

  // Everything listed is seen once it is on screen, including what arrives
  // while it is.
  useEffect(() => {
    if (photos) markSeen();
  }, [photos, markSeen]);

  // The banner's photo, once the list has it.
  useEffect(() => {
    if (opened.current || !initial || !photos) return;
    const photo = photos.find((p) => p.name === initial);
    if (photo) {
      opened.current = true;
      setOpen(photo);
    }
  }, [initial, photos]);

  // Previews, one at a time, newest first; paused while a photo is open.
  useEffect(() => {
    if (!photos || open) return;
    let stopped = false;
    void (async () => {
      for (const photo of photos) {
        if (stopped) return;
        if (previews.has(photo.name)) continue;
        try {
          previews.set(photo.name, await photoFetch(photo, true));
          if (!stopped) redraw((n) => n + 1);
        } catch {
          // A tile without its preview; the next visit tries again.
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [photos, open]);

  if (open)
    return (
      <Viewer
        photo={open}
        preview={previews.get(open.name) ?? null}
        onClose={() => setOpen(null)}
        onDeleted={() => {
          previews.delete(open.name);
          setOpen(null);
          void watch.refresh();
        }}
      />
    );

  if (tooOld)
    return (
      <div className="gallery">
        <p className="sub center">
          This duck’s software does not keep photos for the app yet. Updating the duck will bring
          them.
        </p>
      </div>
    );

  return (
    <div className="gallery">
      {error && !photos && <ErrorNote text={error} />}
      {!photos && !error && <p className="sub center">Asking the duck…</p>}
      {photos && photos.length === 0 && (
        <div className="gallery-empty">
          <p>No photos yet.</p>
          <p className="sub">
            Touch the e-ink display to the duck’s head: it strikes a pose, takes a photo, and
            prints it on the display. The photo shows up here.
          </p>
        </div>
      )}
      {photos && photos.length > 0 && (
        <>
          <p className="sub">
            {photos.length === 1 ? '1 photo' : `${photos.length} photos`} on this duck
          </p>
          <div className="gallery-grid">
            {photos.map((photo) => {
              const src = previews.get(photo.name);
              return (
                <button
                  key={photo.name}
                  className="gallery-tile"
                  onClick={() => setOpen(photo)}
                  aria-label={`Photo taken ${takenAt(photo)}`}
                >
                  {src ? <img src={src} alt="" /> : <span className="gallery-wait" />}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function Viewer({
  photo,
  preview,
  onClose,
  onDeleted,
}: {
  photo: Photo;
  preview: string | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [full, setFull] = useState<string | null>(null);
  const [progress, setProgress] = useState<PhotoProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [native, setNative] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void photoNative()
      .then(setNative)
      .catch(() => {});
  }, []);

  useEffect(() => {
    let stopped = false;
    setError(null);
    const listening = onPhotoProgress((p) => {
      if (!stopped && p.name === photo.name) setProgress(p);
    });
    photoFetch(photo, false)
      .then((url) => !stopped && setFull(url))
      .catch((e) => !stopped && setError(String(e)));
    return () => {
      stopped = true;
      void listening.then((un) => un());
    };
  }, [photo, attempt]);

  const canShare = native || typeof navigator.share === 'function';

  async function save() {
    setError(null);
    try {
      await photoSave(photo);
      setSaved(true);
    } catch (e) {
      setError(String(e));
    }
  }

  async function share() {
    if (!full) return;
    setError(null);
    if (native) {
      try {
        await photoShare(photo);
      } catch (e) {
        setError(String(e));
      }
      return;
    }
    try {
      const blob = await (await fetch(full)).blob();
      const file = new File([blob], `duck-${photo.name}.jpg`, { type: 'image/jpeg' });
      if (navigator.canShare?.({ files: [file] }) === false) {
        setError('This phone cannot share the photo from here.');
        return;
      }
      await navigator.share({ files: [file] });
    } catch (e) {
      // Closing the share sheet is not a failure.
      if ((e as Error)?.name !== 'AbortError') setError(String(e));
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await photoDelete(photo.name);
      onDeleted();
    } catch (e) {
      setError(String(e));
      setBusy(false);
      setConfirming(false);
    }
  }

  const percent =
    progress && progress.total > 0 ? Math.round((100 * progress.done) / progress.total) : 0;

  return (
    <div className="gallery viewer">
      <button className="quiet back" onClick={onClose}>
        ← all photos
      </button>
      <figure className="viewer-photo">
        {full || preview ? (
          <img src={full ?? preview!} alt={`Photo taken ${takenAt(photo)}`} />
        ) : (
          <span className="gallery-wait" />
        )}
        <figcaption className="sub">{takenAt(photo)}</figcaption>
      </figure>

      {!full && !error && (
        <div className="viewer-progress" role="progressbar" aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
          <p className="sub center">
            Bringing the photo over Bluetooth… {progress ? `${percent}%` : ''}
          </p>
        </div>
      )}
      {error && <ErrorNote text={error} />}
      {error && !full && (
        <button className="secondary" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      )}

      {full && native && (
        <button className="primary" onClick={() => void save()} disabled={saved}>
          {saved ? 'Saved to your gallery' : 'Save to gallery'}
        </button>
      )}
      {saved && <p className="sub center">In Pictures › MicroDuck.</p>}
      {full && canShare && (
        <button className={native ? 'secondary' : 'primary'} onClick={() => void share()}>
          {native ? 'Share' : 'Share or save'}
        </button>
      )}
      {full && !canShare && (
        <p className="sub center">This phone offers no way to save the photo from the app yet.</p>
      )}

      {!confirming ? (
        <button className="secondary" onClick={() => setConfirming(true)} disabled={busy}>
          Delete from the duck
        </button>
      ) : (
        <div className="viewer-confirm">
          <p className="sub center">
            Delete this photo from the duck? A copy you saved or shared stays where you put it.
          </p>
          <button className="danger" onClick={() => void remove()} disabled={busy}>
            {busy ? 'Deleting…' : 'Delete'}
          </button>
          <button className="quiet" onClick={() => setConfirming(false)} disabled={busy}>
            Keep it
          </button>
        </div>
      )}
    </div>
  );
}
