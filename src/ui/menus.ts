import { BIOMES, BIOME_IDS, type BiomeId } from '../sim/biomes';
import type { ResultRow } from '../sim/director';
import type { LobbySettings, LobbyState } from '../net/protocol';
import { OUTFITS } from '../render/riderModel';
import type { Quality } from '../render/post';
import { clock, h, num } from './dom';

export interface Prefs { name: string; outfit: number; quality: Quality; volume: number; autoScale: boolean }
export interface MenuActions {
  profile(name: string, outfit: number): void;
  create(): void;
  join(code: string): void;
  solo(): void;
  leave(): void;
  start(): void;
  settings(s: Partial<LobbySettings>): void;
  again(): void;
  resume(): void;
  prefs(p: Partial<Prefs>): void;
}
export const CONTROLS: [string, string, string][] = [
  ['Steer, spin in the air', 'A D or ← →', 'Left stick'],
  ['Tuck, front flip', 'W or ↑', 'Stick up'],
  ['Brake, back flip', 'S or ↓', 'Stick down'],
  ['Hold to load, release to jump', 'Space', 'A / ✕'],
  ['Boost', 'Shift', 'RT / R2'],
  ['Grab (in the air)', 'J  K  L', 'X Y B'],
  ['Use item (hold W or S to aim)', 'E', 'LB / L1'],
  ['Look back', 'C', 'Stick click'],
  ['Back to the piste', 'R', 'View'],
];
const SKILLS: [string, number][] = [['Easy', 0.25], ['Medium', 0.6], ['Hard', 0.95]];
const swatch = (id: BiomeId | 'random') => {
  if (id === 'random') return 'conic-gradient(from 210deg,#3f7fd0,#b4532c,#1c6f57,#7b3a3a,#86c0dc,#3f7fd0)';
  const l = BIOMES[id].look;
  const c = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
  return `linear-gradient(${c(l.zenith)},${c(l.horizon)} 52%,${c(l.rockA)} 53%,${c(l.rockA)} 64%,${c(l.snowTint)} 65%)`;
};

export class Menus {
  el = h('main', { className: 'menu' });
  private view = '';
  private pauseEl: HTMLElement | null = null;
  constructor(private act: MenuActions, private prefs: Prefs, readonly canHost: boolean) {}

  private show(view: string, ...kids: (Node | null)[]) {
    this.view = view;
    this.el.className = `menu ${view}`;
    this.el.replaceChildren(...kids.filter((k): k is Node => !!k));
    this.el.hidden = false;
  }
  get current() { return this.view; }
  hide() {
    this.view = '';
    this.el.hidden = true;
    this.el.replaceChildren();
  }

  private profile(onChange: () => void) {
    const name = h('input', { id: 'rider-name', value: this.prefs.name, maxLength: 14, placeholder: 'Rider name', autocomplete: 'off', spellcheck: false });
    name.addEventListener('input', () => {
      this.prefs.name = name.value;
      onChange();
    });
    const sw = OUTFITS.map((o, i) =>
      h('button', {
        type: 'button', className: 'sw', title: o.name, 'aria-label': `${o.name} outfit`, 'aria-pressed': String(i === this.prefs.outfit),
        vars: { '--a': hex(o.a), '--b': hex(o.b), '--p': hex(o.pants) },
        onclick: () => {
          this.prefs.outfit = i;
          sw.forEach((s, k) => s.setAttribute('aria-pressed', String(k === i)));
          onChange();
        },
      }));
    return h('div', { className: 'profile' }, h('label', { htmlFor: 'rider-name' }, 'Your name'), name, h('span', { className: 'lab' }, 'Outfit'), h('div', { className: 'sws' }, sw));
  }

  home(code = '', error = '') {
    const act = this.act;
    const save = () => act.profile(this.prefs.name, this.prefs.outfit);
    const input = h('input', { id: 'join-code', value: code, maxLength: 5, placeholder: 'Lobby code', autocomplete: 'off', spellcheck: false, className: 'code' });
    input.addEventListener('input', () => (input.value = input.value.toUpperCase()));
    const join = h('form', { className: 'join', onsubmit: (e: Event) => (e.preventDefault(), act.join(input.value)) }, input, h('button', { className: code ? 'go' : 'alt' }, 'Join'));
    this.show('home',
      h('section', { className: 'panel' },
        h('h1', {}, 'Surf Alpine'),
        h('p', { className: 'lede' }, code ? 'You have been invited to a race.' : 'Race seven rivals down a mountain nobody has ridden before.'),
        this.profile(save),
        this.canHost
          ? h('div', { className: 'acts' }, code ? join : h('button', { className: 'go', onclick: act.create }, 'Create a lobby'), code ? h('button', { className: 'alt', onclick: act.create }, 'Create my own lobby') : join, h('button', { className: 'alt', onclick: act.solo }, 'Ride solo with bots'))
          : h('div', { className: 'acts' }, h('button', { className: 'go', onclick: act.solo }, 'Ride with bots'), h('p', { className: 'note' }, 'This preview page cannot open peer-to-peer connections, so it is solo only. Host the game anywhere else to race friends.')),
        error ? h('p', { className: 'err', role: 'alert' }, error) : null,
        h('div', { className: 'links' }, h('button', { onclick: () => this.pause(false) }, 'Settings and controls'))));
    if (code) this.el.querySelector<HTMLButtonElement>('.join button')?.focus();
  }
  busy(text: string) {
    this.show('busy', h('section', { className: 'panel small' }, h('p', { className: 'lede' }, text), h('div', { className: 'bar run' }, h('i', {}))));
  }

  lobby(l: LobbyState, host: boolean, me: string, online: boolean) {
    const act = this.act;
    const s = l.settings;
    const link = `${location.origin}${location.pathname}${location.search}#${l.code}`;
    const copy = h('button', { className: 'alt', onclick: async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = 'Link copied';
      } catch {
        copy.textContent = 'Copy blocked, share the code';
      }
      setTimeout(() => (copy.textContent = 'Copy invite link'), 1800);
    } }, 'Copy invite link');
    const seats = Array.from({ length: 8 }, (_, i) => {
      const p = l.players[i];
      if (!p) return h('li', { className: 'empty' }, s.bots ? 'Bot' : 'Open');
      return h('li', { vars: { '--c': OUTFITS[p.outfit].css } }, h('i', {}), h('b', {}, p.name), p.host ? h('span', {}, 'Host') : p.id === me ? h('span', {}, 'You') : null);
    });
    const biomes = (['random', ...BIOME_IDS] as (BiomeId | 'random')[]).map((id) =>
      h('button', { type: 'button', className: 'biome', disabled: !host, 'aria-pressed': String(s.biome === id), vars: { '--bg': swatch(id) }, onclick: () => act.settings({ biome: id }) },
        h('b', {}, id === 'random' ? 'Random' : BIOMES[id].name)));
    const seed = h('input', { id: 'seed', value: String(s.seed), inputMode: 'numeric', maxLength: 9, disabled: !host });
    seed.addEventListener('change', () => act.settings({ seed: Math.max(1, Number(seed.value.replace(/\D/g, '')) || 1) }));
    const focusSeed = document.activeElement?.id === 'seed';
    if (focusSeed && this.view === 'lobby') return; // do not yank the field from under the host's cursor
    this.show('lobby',
      h('section', { className: 'panel wide' },
        h('header', {},
          online ? h('div', { className: 'invite' }, h('span', { className: 'lab' }, 'Lobby code'), h('strong', {}, l.code), copy) : h('div', { className: 'invite' }, h('strong', {}, 'Solo race')),
          h('button', { className: 'quiet', onclick: act.leave }, 'Leave')),
        h('div', { className: 'cols' },
          h('div', {}, h('h2', {}, `Riders ${l.players.length}/8`), h('ol', { className: 'seats' }, seats),
            h('div', { className: 'opts' },
              h('label', { className: 'check' }, h('input', { id: 'bots', type: 'checkbox', checked: s.bots, disabled: !host, onchange: (e: Event) => act.settings({ bots: (e.target as HTMLInputElement).checked }) }), 'Fill empty places with bots'),
              h('div', { className: 'seg', role: 'group', 'aria-label': 'Bot skill' }, SKILLS.map(([n, v]) => h('button', { type: 'button', disabled: !host || !s.bots, 'aria-pressed': String(Math.abs(s.skill - v) < 0.05), onclick: () => act.settings({ skill: v }) }, n))))),
          h('div', {}, h('h2', {}, 'Mountain'), h('div', { className: 'biomes' }, biomes),
            h('p', { className: 'blurb' }, s.biome === 'random' ? 'A surprise every race.' : BIOMES[s.biome].blurb),
            h('div', { className: 'seed' }, h('label', { htmlFor: 'seed' }, 'Course seed'), seed, host ? h('button', { type: 'button', className: 'alt', onclick: () => { (document.activeElement as HTMLElement)?.blur(); act.settings({ seed: 1 + Math.floor(Math.random() * 999999) }); } }, 'New course') : null))),
        h('footer', {}, l.phase === 'racing' || l.phase === 'loading'
          ? h('p', { className: 'wait' }, 'A race is under way. You are in the next one.')
          : host ? h('button', { className: 'go', onclick: act.start }, 'Start race') : h('p', { className: 'wait' }, 'Waiting for the host to start.'))));
  }

  loading(biome: BiomeId, seed: number) {
    const bar = h('i', {});
    const what = h('p', {}, 'Raising the mountain');
    this.show('loading', h('section', { className: 'load' }, h('h1', {}, BIOMES[biome].name), h('p', { className: 'lede' }, BIOMES[biome].blurb), h('div', { className: 'bar' }, bar), h('div', { className: 'row' }, what, h('p', {}, `Course ${seed}`))));
    return (p: number, w: string) => {
      bar.style.width = `${Math.round(p * 100)}%`;
      what.textContent = w;
    };
  }

  results(rows: ResultRow[], meSlot: number, outfits: Map<number, number>, host: boolean) {
    const best = Math.max(...rows.map((r) => r.total), 1);
    const win = rows[0];
    const mine = rows.findIndex((r) => r.slot === meSlot);
    const title = mine === 0 ? 'You win' : `${win.name} wins`;
    const upset = win.place > 1 ? `Crossed the line in place ${win.place}, won it on tricks.` : 'First across the line, and first on points.';
    this.show('results',
      h('section', { className: 'panel wide' },
        h('h1', {}, title), h('p', { className: 'lede' }, upset),
        h('div', { className: 'key' }, h('span', { className: 'k1' }, 'Finishing place'), h('span', { className: 'k2' }, 'Tricks')),
        h('ol', { className: 'table' }, rows.map((r, i) =>
          h('li', { className: r.slot === meSlot ? 'me' : '', vars: { '--c': OUTFITS[outfits.get(r.slot) ?? 0].css } },
            h('b', { className: 'n' }, String(i + 1)), h('span', { className: 'who' }, r.name), h('span', { className: 't' }, r.time === null ? 'Did not finish' : clock(r.time)),
            h('div', { className: 'pts' }, h('i', { className: 'k1', style: { width: `${(r.placement / best) * 100}%` } }), h('i', { className: 'k2', style: { width: `${(r.tricks / best) * 100}%` } })),
            h('b', { className: 'tot' }, num(r.total))))),
        h('footer', {}, host ? h('button', { className: 'go', onclick: this.act.again }, 'Next race') : h('p', { className: 'wait' }, 'Waiting for the host.'), h('button', { className: 'quiet', onclick: this.act.leave }, 'Leave'))));
  }

  /** Settings sheet; doubles as the in-race menu (the race does not stop). */
  pause(racing: boolean) {
    if (this.pauseEl) return this.closePause();
    const p = this.prefs;
    const q = (['low', 'medium', 'high', 'ultra'] as Quality[]).map((k) =>
      h('button', { type: 'button', 'aria-pressed': String(p.quality === k), onclick: () => {
        p.quality = k;
        q.forEach((b) => b.setAttribute('aria-pressed', String(b.textContent!.toLowerCase() === k)));
        this.act.prefs({ quality: k });
      } }, k[0].toUpperCase() + k.slice(1)));
    this.pauseEl = h('div', { className: 'sheet' }, h('section', { className: 'panel' }, h('div', { className: 'halves' }, h('div', {},
      h('h2', {}, racing ? 'Race menu' : 'Settings'),
      racing ? h('p', { className: 'note' }, 'The race carries on while this is open.') : null,
      h('span', { className: 'lab' }, 'Graphics'), h('div', { className: 'seg' }, q),
      h('label', { className: 'check' }, h('input', { id: 'autoscale', type: 'checkbox', checked: p.autoScale, onchange: (e: Event) => this.act.prefs({ autoScale: (e.target as HTMLInputElement).checked }) }), 'Lower resolution if the frame rate drops'),
      h('label', { className: 'lab', htmlFor: 'volume' }, 'Sound'),
      h('input', { id: 'volume', type: 'range', min: '0', max: '1', step: '0.05', value: String(p.volume), oninput: (e: Event) => this.act.prefs({ volume: Number((e.target as HTMLInputElement).value) }) })),
      h('div', {}, h('h2', {}, 'Controls'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Move'), h('th', {}, 'Keyboard'), h('th', {}, 'Gamepad'))), h('tbody', {}, CONTROLS.map((c) => h('tr', {}, c.map((x, i) => h('td', {}, i ? h('kbd', {}, x) : x)))))))),
      h('footer', {}, h('button', { className: 'go', onclick: () => this.closePause() }, racing ? 'Back to the race' : 'Done'), racing ? h('button', { className: 'quiet', onclick: () => { this.closePause(); this.act.leave(); } }, 'Leave race') : null)));
    document.body.append(this.pauseEl);
    this.pauseEl.querySelector<HTMLButtonElement>('.go')?.focus();
  }
  closePause() {
    this.pauseEl?.remove();
    this.pauseEl = null;
    this.act.resume();
  }
  get paused() { return !!this.pauseEl; }
}
const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
