/**
 * A thumb stick, over the video.
 *
 * Replaces a pad of hold-to-press buttons that could not be held. The reason
 * is worth keeping: a `<button>` with `onPointerLeave` stops the moment the
 * finger slides off it, and a thumb on glass slides constantly — so the robot
 * stuttered to a halt every time the person driving it moved slightly. The fix
 * is `setPointerCapture`, which routes every later event from that finger to
 * this element wherever it goes, and having taken the capture there is no
 * reason to keep the buttons: a stick says *how much*, which is what driving
 * something you are watching across a room actually wants.
 *
 * **Nothing here knows what a robot is.** It reports a vector in −1..1 and the
 * screen above decides what that means in metres and radians per second.
 */

import { useEffect, useRef, useState } from 'react';

/** How far from centre counts as still, as a fraction of the radius.
 *
 *  A thumb resting on glass is never quite still, and without this the robot
 *  creeps while somebody is holding the stick and believing they are not.
 *
 *  0.1, which is `padd`'s `--deadzone`. The reasons differ — a physical stick
 *  drifts, a thumb wobbles — but the number a person has to get used to should
 *  not, and the pad is what they will compare this against. */
const DEAD_ZONE = 0.1;

export type Vector = { x: number; y: number };

const STILL: Vector = { x: 0, y: 0 };

type Props = {
  /** Called on every change, including the zero when the finger lifts. */
  onChange: (v: Vector) => void;
  /** Ignore input — the link is not up. */
  disabled?: boolean;
  /** The stick is drawn turned a quarter clockwise — the driving page on a
   *  phone held upright (`.drive-land`). The finger is read in the screen's
   *  axes, so they are turned back here, or up would steer sideways. */
  turned?: boolean;
};

export default function Joystick({ onChange, disabled, turned }: Props) {
  const base = useRef<HTMLDivElement | null>(null);
  const [knob, setKnob] = useState<Vector>(STILL);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (disabled) {
      setHeld(false);
      setKnob(STILL);
      onChange(STILL);
    }
  }, [disabled]);

  /** Where the finger is, as −1..1 from the centre of the base. */
  function vectorFrom(event: React.PointerEvent): Vector {
    const box = base.current?.getBoundingClientRect();
    if (!box) return STILL;
    const radius = box.width / 2;
    const sx = (event.clientX - (box.left + radius)) / radius;
    const sy = (event.clientY - (box.top + radius)) / radius;
    // Screen y grows downward and forward is up, so this is negated once,
    // here, rather than by every caller. Turned a quarter clockwise, the
    // stick's up is the screen's right and its right is the screen's down.
    const dx = turned ? sy : sx;
    const dy = turned ? sx : -sy;

    const magnitude = Math.hypot(dx, dy);
    if (magnitude < DEAD_ZONE) return STILL;
    // Clamp to the rim rather than letting a finger dragged across the screen
    // ask for more than full speed.
    const scale = magnitude > 1 ? 1 / magnitude : 1;
    return { x: dx * scale, y: dy * scale };
  }

  function move(event: React.PointerEvent) {
    const next = vectorFrom(event);
    setKnob(next);
    onChange(next);
  }

  function grab(event: React.PointerEvent) {
    if (disabled) return;
    // **The whole point.** Without capture, a finger that slides off this
    // element stops generating events here and the robot stops with it.
    event.currentTarget.setPointerCapture(event.pointerId);
    setHeld(true);
    move(event);
  }

  function release(event: React.PointerEvent) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setHeld(false);
    setKnob(STILL);
    onChange(STILL);
  }

  return (
    <div
      ref={base}
      className={`stick${held ? ' held' : ''}${disabled ? ' off' : ''}`}
      onPointerDown={grab}
      onPointerMove={(e) => held && move(e)}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      <div
        className="knob"
        style={{
          // Half the radius of travel, so the knob stays inside the base.
          transform: `translate(${knob.x * 50}%, ${-knob.y * 50}%)`,
        }}
      />
    </div>
  );
}
