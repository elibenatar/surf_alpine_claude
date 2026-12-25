import type { RailKind } from './course';

export interface TrickResult { name: string; points: number; combo: number; quality: 0 | 1 | 2 }
export const GRABS = ['', 'Indy', 'Method', 'Tail Grab'];
const FLIPS = ['', '', 'Double ', 'Triple ', 'Quad '];

/** Names, scores and chains tricks. Repeats are worth less, linked tricks more. */
export class TrickBook {
  total = 0;
  best = 0;
  bestName = '';
  combo = 0;
  grabId = 0;
  private window = 0;
  private recent: string[] = [];

  tick(dt: number, riding: boolean) {
    if (riding && this.window > 0) {
      this.window -= dt;
      if (this.window <= 0) this.combo = 0;
    }
  }
  bail() {
    this.combo = 0;
    this.window = 0;
    this.grabId = 0;
  }
  value(spin: number, flip: number, grab: number, air: number): number {
    const halves = Math.floor(Math.abs(spin) / Math.PI + 0.32);
    const flips = Math.floor(Math.abs(flip) / (Math.PI * 2) + 0.22);
    let p = halves * 90 * (1 + 0.12 * Math.max(0, halves - 1)) + flips * 330 * (1 + 0.25 * Math.max(0, flips - 1));
    if (halves > 1 && flips > 0) p *= 1.25;
    if (grab > 0.15) p += 70 + Math.min(grab, 2.5) * 150;
    if (air > 1.1) p += Math.min(air - 1.1, 3) * 70;
    return Math.round(p);
  }
  grindValue(t: number) {
    return Math.round(60 + t * 210);
  }
  private bank(key: string, name: string, raw: number, quality: 0 | 1 | 2): TrickResult {
    const repeats = this.recent.filter((k) => k === key).length;
    this.recent.push(key);
    if (this.recent.length > 6) this.recent.shift();
    this.combo = this.window > 0 || this.combo > 0 ? this.combo + 1 : 1;
    this.window = 2.4;
    const mult = Math.min(3, 1 + 0.25 * (this.combo - 1));
    const points = Math.max(10, Math.round((raw * [0.4, 1, 1.2][quality] * mult * 0.65 ** repeats) / 10) * 10);
    this.total += points;
    if (points > this.best) {
      this.best = points;
      this.bestName = name;
    }
    return { name, points, combo: this.combo, quality };
  }
  land(spin: number, flip: number, grab: number, air: number, quality: 0 | 1 | 2): TrickResult | null {
    const raw = this.value(spin, flip, grab, air);
    if (raw < 60) {
      this.grabId = 0;
      return null;
    }
    const halves = Math.floor(Math.abs(spin) / Math.PI + 0.32);
    const flips = Math.floor(Math.abs(flip) / (Math.PI * 2) + 0.22);
    const parts: string[] = [];
    if (flips) parts.push((FLIPS[Math.min(4, flips)] || '') + (flip > 0 ? 'Backflip' : 'Frontflip'));
    if (halves) parts.push(`${spin > 0 ? 'Frontside' : 'Backside'} ${halves * 180}`);
    if (grab > 0.15 && this.grabId) parts.push(GRABS[this.grabId]);
    const name = parts.join(' ') || 'Big Air';
    this.grabId = 0;
    return this.bank(`${flips}|${Math.sign(flip)}|${halves}|${Math.sign(spin)}|${grab > 0.15}`, name, raw, quality);
  }
  endGrind(t: number, slide: boolean, kind: RailKind): TrickResult | null {
    if (t < 0.12) return null;
    return this.bank(`g${slide}${kind}`, `${slide ? 'Boardslide' : '50-50'}${kind === 'log' ? ' (log)' : ''}`, this.grindValue(t), 2);
  }
}
