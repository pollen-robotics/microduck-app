/**
 * The duck's eye, on the home screen: the camera, and nothing to steer with.
 *
 * **Watching, not driving.** No stick and no twists: this page sends nothing
 * that moves the duck. The session is `Drive`'s — see that screen for the
 * visibility pause, the StrictMode mount and the rotation — cut down to the
 * picture and `robot.state` (for "fallen over"). The modes, the light and
 * getting up are the home screen's, over Bluetooth, so this never switches a
 * game: **unlike `Drive`, opening it does not turn the games off**, since the
 * duck on its own is something you leave on and watch.
 */

import { useEffect, useRef, useState } from 'react';
import {
  ensureLocalNetwork,
  subscribeLine,
  videoLine,
  type RobotState,
  type VideoInfo,
} from '../robot/api';
import { Session, type Phase } from '../robot/webrtc';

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
  const session = useRef<Session | null>(null);
  const mounted = useRef(true);
  const [phase, setPhase] = useState<Phase>('idle');
  const [state, setState] = useState<RobotState | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);

  useEffect(() => {
    mounted.current = true;
    const pause = () => session.current?.close();
    const visibility = () => {
      if (document.hidden) pause();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pause);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pause);
      session.current?.close();
      session.current = null;
    };
  }, []);

  useEffect(() => {
    void connect();
  }, [ip]);

  useEffect(() => {
    if (phase !== 'connected') return;
    void subscribeLine(5).then((line) => session.current?.send(line));
    void videoLine().then((line) => session.current?.send(line));
  }, [phase]);

  async function connect() {
    session.current?.close();
    try {
      await ensureLocalNetwork();
    } catch {
      setPhase('failed');
      return;
    }
    if (!mounted.current) return;
    const s = new Session(ip, {
      onPhase: setPhase,
      onStream: (stream) => {
        if (video.current) video.current.srcObject = stream;
      },
      onLine: (value) => {
        const line = value as { method?: string; params?: unknown; result?: unknown };
        if (line?.method === 'robot.state' && line.params) setState(line.params as RobotState);
        else if (line?.method === 'media.video' && line.params) setInfo(line.params as VideoInfo);
        else if (line?.result && (line.result as VideoInfo).rotate !== undefined)
          setInfo(line.result as VideoInfo);
      },
    });
    session.current = s;
    s.connect();
  }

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
            <button className="eye-retry" aria-label="Try the video again" onClick={() => void connect()}>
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
