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

import { useEffect, useRef } from 'react';
import { useVideo } from '../robot/video';

export default function Live({
  ip,
  accent,
  opening,
}: {
  /** Where the video is: the duck's wifi address. */
  ip: string;
  /** The frame's colour: the mode that is on. */
  accent: string;
  /** Just woken: the picture appears the way an eye opens, lids parting from
   *  the line the sleeping screen drew across the middle, with a blink. */
  opening?: boolean;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const { phase, stream, state, info, retry } = useVideo(ip);

  useEffect(() => {
    if (video.current && video.current.srcObject !== stream) video.current.srcObject = stream;
  }, [stream]);

  const live = phase === 'connected';
  const mount = info ? ((info.rotate % 360) + 360) % 360 : 0;
  const quarter = mount === 90 || mount === 270;
  const [w, h] = info ? (quarter ? [info.height, info.width] : [info.width, info.height]) : [16, 9];
  const down = phase === 'failed' || phase === 'closed' || phase === 'idle';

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
        {opening && (
          <>
            <span className="eyelid top" aria-hidden />
            <span className="eyelid bottom" aria-hidden />
          </>
        )}
      </div>
    </div>
  );
}
