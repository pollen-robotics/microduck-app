/**
 * The duck's eye, on the home screen: the camera, and nothing to steer with.
 *
 * **Watching, not driving.** No stick and no twists: this page sends nothing
 * that moves the duck. The connection is the shared one (`robot/video.ts`),
 * the same the driving page uses, so going to drive and coming back keeps the
 * picture rather than reconnecting. The modes, the light and getting up are
 * the home screen's, over Bluetooth, so this never switches a game: opening
 * it does not turn the games off, since the duck on its own is something you
 * leave on and watch.
 */

import { useEffect, useRef, useState } from 'react';
import { useVideo } from '../robot/video';

/** The blink is 1.2 s; past this the lids are taken away whether or not it
 *  ever finished (a stalled animation must not hide the picture: PR #48). */
const LIDS_MS = 1600;

/** The streams whose eye has already opened on home: coming back from Drive
 *  to the same picture does not blink again. A new connection — the first
 *  one, or after the duck slept — is a new stream, and opens its eye. */
const opened = new WeakSet<MediaStream>();

export default function Live({
  ip,
  accent,
  opening,
}: {
  /** Where the video is: the duck's wifi address. */
  ip: string;
  /** The frame's colour: the mode that is on. */
  accent: string;
  /** Just woken: the eye opens even on a picture it has opened before. */
  opening?: boolean;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const { phase, stream, state, info, retry } = useVideo(ip);

  useEffect(() => {
    if (video.current && video.current.srcObject !== stream) video.current.srcObject = stream;
  }, [stream]);

  // **The eye opens when the picture arrives**, the way an eye opens: lids
  // parting from the line across the middle, with a blink. Shut until the
  // first frame plays — over the black of connecting, not after it — then
  // the blink, then gone: on the first connection as after waking it.
  const [lids, setLids] = useState<'none' | 'shut' | 'opening'>(() =>
    opening || !stream || !opened.has(stream) ? 'shut' : 'none',
  );
  const down = phase === 'failed' || phase === 'closed' || phase === 'idle';
  useEffect(() => {
    if (opening) setLids('shut');
  }, [opening]);
  useEffect(() => {
    // No picture coming: no lids over the retry.
    if (down) setLids((was) => (was === 'shut' ? 'none' : was));
  }, [down]);
  useEffect(() => {
    if (lids !== 'opening') return;
    const timer = window.setTimeout(() => setLids('none'), LIDS_MS);
    return () => window.clearTimeout(timer);
  }, [lids]);
  // And if the first frame is never announced, the lids open anyway soon after
  // the connection is up: shut lids must never be what hides the picture.
  const connected = phase === 'connected';
  useEffect(() => {
    if (!connected || lids !== 'shut') return;
    const timer = window.setTimeout(playing, 2500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, lids, stream]);
  function playing() {
    if (stream) opened.add(stream);
    setLids((was) => (was === 'shut' ? 'opening' : was));
  }

  const live = phase === 'connected';
  const mount = info ? ((info.rotate % 360) + 360) % 360 : 0;
  const quarter = mount === 90 || mount === 270;
  const [w, h] = info ? (quarter ? [info.height, info.width] : [info.width, info.height]) : [16, 9];

  return (
    <div className="eye" style={{ '--accent': accent } as React.CSSProperties}>
      <div className="viewport" style={{ aspectRatio: `${w} / ${h}` }}>
        <video
          ref={video}
          className={`stream${mount ? ` turn${mount}` : ''}`}
          autoPlay
          playsInline
          muted
          controls={false}
          onPlaying={playing}
        />
        <span className="eye-tags">
          <span className={`eye-tag${live ? ' live' : ''}`}>
            <span className="eye-dot" />
            {live ? 'Live' : down ? 'No video' : 'Connecting'}
          </span>
          {down && (
            <button className="eye-retry" aria-label="Try the video again" onClick={retry}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M20 12a8 8 0 1 1-2.6-5.9" />
                <path d="M20 3v5h-5" />
              </svg>
            </button>
          )}
        </span>
        {state?.safety.fallen && <span className="eye-fallen">Fallen over</span>}
        {lids !== 'none' && (
          <>
            <span className={`eyelid top ${lids}`} aria-hidden />
            <span
              className={`eyelid bottom ${lids}`}
              aria-hidden
              onAnimationEnd={() => setLids('none')}
            />
          </>
        )}
      </div>
    </div>
  );
}
