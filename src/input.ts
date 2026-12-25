import { noInput, type RiderInput } from './sim/rider';

export interface Actions { use: number | null; reset: boolean; menu: boolean; lookBack: boolean; anyPitch: number }

const MAP: Record<string, string> = {
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  Space: 'jump', ShiftLeft: 'boost', ShiftRight: 'boost', KeyJ: 'g1', KeyK: 'g2', KeyL: 'g3', Digit1: 'g1', Digit2: 'g2', Digit3: 'g3',
  KeyE: 'use', KeyF: 'use', Enter: 'use', KeyC: 'back', KeyR: 'reset', Escape: 'menu',
};

/** Keyboard and standard-layout gamepads, merged. */
export class Input {
  private held = new Set<string>();
  private hits = new Set<string>();
  private pad: boolean[] = [];
  usingPad = false;
  enabled = false;

  constructor() {
    addEventListener('keydown', (e) => {
      const a = MAP[e.code];
      if (!a || !this.enabled || (e.target as HTMLElement)?.tagName === 'INPUT') return;
      e.preventDefault();
      if (!e.repeat) this.hits.add(a);
      this.held.add(a);
      this.usingPad = false;
    });
    addEventListener('keyup', (e) => {
      const a = MAP[e.code];
      if (a) this.held.delete(a);
    });
    addEventListener('blur', () => this.held.clear());
  }
  reset() {
    this.held.clear();
    this.hits.clear();
  }
  read(): { rider: RiderInput; act: Actions } {
    const h = this.held;
    const r = noInput();
    r.steer = (h.has('right') ? 1 : 0) - (h.has('left') ? 1 : 0);
    r.pitch = (h.has('up') ? 1 : 0) - (h.has('down') ? 1 : 0);
    r.jump = h.has('jump');
    r.boost = h.has('boost');
    r.grab = h.has('g1') ? 1 : h.has('g2') ? 2 : h.has('g3') ? 3 : 0;
    const act: Actions = { use: this.hits.has('use') ? r.pitch : null, reset: this.hits.has('reset'), menu: this.hits.has('menu'), lookBack: h.has('back'), anyPitch: r.pitch };
    const p = navigator.getGamepads?.().find((g) => g && g.mapping === 'standard');
    if (p && this.enabled) {
      const b = (i: number) => p.buttons[i]?.pressed ?? false;
      const hit = (i: number) => b(i) && !this.pad[i];
      const dz = (v: number) => (Math.abs(v) < 0.16 ? 0 : ((Math.abs(v) - 0.16) / 0.84) * Math.sign(v));
      const x = dz(p.axes[0]) || (b(15) ? 1 : 0) - (b(14) ? 1 : 0);
      const y = -dz(p.axes[1]) || (b(12) ? 1 : 0) - (b(13) ? 1 : 0);
      if (x || y || p.buttons.some((q) => q.pressed)) this.usingPad = true;
      if (this.usingPad) {
        r.steer = r.steer || x;
        r.pitch = r.pitch || y;
        r.jump ||= b(0);
        r.boost ||= b(7) || b(5);
        r.grab ||= b(2) ? 1 : b(3) ? 2 : b(1) ? 3 : 0;
        if (hit(4) || hit(6)) act.use = Math.abs(r.pitch) > 0.4 ? Math.sign(r.pitch) : 0;
        act.reset ||= hit(8);
        act.menu ||= hit(9);
        act.lookBack ||= b(10) || b(11);
      }
      this.pad = p.buttons.map((q) => q.pressed);
    }
    this.hits.clear();
    return { rider: r, act };
  }
}
