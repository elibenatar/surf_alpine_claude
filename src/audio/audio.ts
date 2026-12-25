import { clamp01, smoothstep } from '../core/math';
import { Mode } from '../sim/rider';
import { F, type RiderState } from '../sim/state';

/** All sound is synthesised: filtered noise for wind and edges, short envelopes for everything else. */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private loops: Record<'wind' | 'carve' | 'grind' | 'storm' | 'rumble', { g: GainNode; f: BiquadFilterNode }> | null = null;
  volume = 0.7;

  /** Browsers only allow audio after a gesture, so this is called from clicks. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const c = (this.ctx = new AudioContext());
    this.master = c.createGain();
    this.master.gain.value = this.volume;
    const comp = c.createDynamicsCompressor();
    this.master.connect(comp).connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 3, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const loop = (type: BiquadFilterType, freq: number, q: number) => {
      const s = c.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      const f = c.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = c.createGain();
      g.gain.value = 0;
      s.connect(f).connect(g).connect(this.master);
      s.start(0, Math.random() * 2);
      return { g, f };
    };
    this.loops = { wind: loop('bandpass', 500, 0.7), carve: loop('bandpass', 2400, 0.8), grind: loop('bandpass', 3200, 9), storm: loop('bandpass', 380, 2.2), rumble: loop('lowpass', 90, 1) };
  }
  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }
  silence() {
    if (!this.ctx || !this.loops) return;
    for (const l of Object.values(this.loops)) l.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.15);
  }
  ride(s: RiderState, storm: number, avalanche: number) {
    if (!this.ctx || !this.loops) return;
    const t = this.ctx.currentTime;
    const v = Math.hypot(s.vx, s.vy, s.vz);
    const k = clamp01(v / 55);
    const set = (l: { g: GainNode; f: BiquadFilterNode }, g: number, f: number) => {
      l.g.gain.setTargetAtTime(g, t, 0.06);
      l.f.frequency.setTargetAtTime(f, t, 0.08);
    };
    const contact = s.mode === Mode.Ride;
    set(this.loops.wind, 0.05 + 0.42 * k * k + (s.mode === Mode.Air ? 0.06 : 0), 260 + 900 * k + 60 * Math.sin(t * 1.7));
    set(this.loops.carve, contact ? (0.03 + 0.34 * Math.abs(s.edge) + 0.3 * s.brake) * smoothstep(2, 20, v) : s.mode === Mode.Crash ? 0.2 * k : 0, 1100 + 1900 * k + 700 * Math.abs(s.edge));
    set(this.loops.grind, s.mode === Mode.Grind ? 0.34 : 0, 2700 + 900 * Math.sin(t * 23));
    set(this.loops.storm, storm * 0.5, 330 + 180 * Math.sin(t * 1.1) + 90 * Math.sin(t * 2.7));
    set(this.loops.rumble, avalanche * 1.4 + (s.flags & F.Yeti ? 0.35 : 0), 80 + 60 * avalanche);
  }

  private tone(f0: number, f1: number, dur: number, gain: number, type: OscillatorType = 'triangle', delay = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  private hiss(freq: number, dur: number, gain: number, q = 0.8, to = freq, type: BiquadFilterType = 'bandpass') {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 2);
    s.stop(t + dur);
  }
  beep(go: boolean) { this.tone(go ? 880 : 440, go ? 880 : 440, go ? 0.55 : 0.2, 0.28, 'square'); }
  ollie(p: number) { this.hiss(900, 0.22, 0.25 + p * 0.2, 0.9, 2600); }
  land(i: number) {
    this.hiss(420, 0.28 + i * 0.012, Math.min(0.9, 0.2 + i * 0.035), 0.7, 120, 'lowpass');
    this.tone(95, 42, 0.18, Math.min(0.6, i * 0.03), 'sine');
  }
  /** Board meeting steel. */
  clank() {
    [523, 1310, 2140].forEach((f, i) => this.tone(f, f * 0.985, 0.16 - i * 0.03, 0.13 - i * 0.03, 'triangle'));
    this.hiss(3200, 0.12, 0.35, 2.5, 1800);
  }
  trick(level: number) {
    const base = [523, 587, 659, 784, 880][Math.min(4, level)];
    [1, 1.25, 1.5].forEach((m, i) => this.tone(base * m, base * m, 0.22, 0.12, 'triangle', i * 0.055));
  }
  crash() { this.hiss(600, 0.7, 0.8, 0.5, 110, 'lowpass'); this.tone(160, 38, 0.4, 0.5, 'sawtooth'); }
  box() { [660, 990, 1320].forEach((f, i) => this.tone(f, f * 1.02, 0.18, 0.12, 'sine', i * 0.045)); }
  tick() { this.tone(1250, 1250, 0.035, 0.07, 'square'); }
  got() { this.tone(784, 784, 0.1, 0.15); this.tone(1175, 1175, 0.25, 0.15, 'triangle', 0.09); }
  throwBall() { this.hiss(700, 0.25, 0.4, 1.2, 1900); }
  boost() { this.hiss(500, 0.8, 0.4, 0.8, 3200); this.tone(180, 520, 0.5, 0.14, 'sawtooth'); }
  warn() { this.tone(988, 988, 0.09, 0.16, 'square'); this.tone(740, 740, 0.09, 0.16, 'square', 0.11); }
  shieldUp() { [880, 1320, 1760].forEach((f, i) => this.tone(f, f, 0.4, 0.07, 'sine', i * 0.05)); }
  shatter() { this.hiss(5200, 0.35, 0.4, 2.5, 7800); [2400, 3100, 3900].forEach((f, i) => this.tone(f, f * 0.8, 0.2, 0.06, 'sine', i * 0.03)); }
  boom() { this.hiss(300, 1.3, 1, 0.5, 50, 'lowpass'); this.tone(110, 28, 1, 0.7, 'sine'); }
  roar() { this.tone(130, 62, 0.9, 0.45, 'sawtooth'); this.tone(97, 50, 1, 0.4, 'square'); this.hiss(500, 0.8, 0.35, 1, 200); }
  finish() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.5, 0.16, 'triangle', i * 0.12)); }
}
