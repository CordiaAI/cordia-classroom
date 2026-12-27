import { clamp } from './engine.mjs';

// How a held thing hangs from the finger: it swings behind the movement (z), tips toward it in depth (x, y) and is
// lifted (up). arm: which side of its middle it is held by, -1 to 1; held below the middle it swings the other way.
export class Hang {
  constructor(mover) {
    this.z = mover.spring(0, 0.5, 0.3, 0.03);
    this.rx = mover.spring(0, 0.42, 0.42, 0.03);
    this.ry = mover.spring(0, 0.42, 0.42, 0.03);
    this.up = mover.spring(0, 0.34, 0.6, 0.003);
  }
  lift() { this.up.to(1); }
  // vx, vy in px/s; most: degrees
  pull(vx, vy, arm, most = 13, tip = 22) {
    this.z.to(clamp(vx * 0.02 * arm, -most, most));
    this.ry.to(clamp(vx * 0.022, -tip, tip));
    this.rx.to(clamp(vy * -0.022, -tip, tip));
  }
  calm() { this.z.to(0); this.rx.to(0); this.ry.to(0); }
  drop() { this.calm(); this.up.to(0); }
}
