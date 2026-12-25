import type { RosterEntry } from '../sim/director';
import { ITEM_INFO, ITEMS, itemOdds, type ItemId } from '../sim/items';
import type { TrickResult } from '../sim/tricks';
import { COURSE_LENGTH } from '../sim/course';
import { OUTFITS } from '../render/riderModel';
import { clock, h, num, ordinal } from './dom';

export interface HudFrame {
  time: number; place: number; total: number; speed: number; boost: number; boosting: boolean; score: number;
  order: number[]; progress: Map<number, number>; live: { text: string; points: number } | null;
}

export class Hud {
  el: HTMLElement;
  private q: Record<string, HTMLElement> = {};
  private rows = new Map<number, HTMLElement>();
  private dots = new Map<number, HTMLElement>();
  private last: Record<string, string> = {};
  private item: ItemId = 'none';
  private rollUntil = 0;
  private rollStep = 0;
  private trickTimer = 0;
  private warnTimer = 0;
  onTick: () => void = () => {};

  constructor(private icons: () => Record<ItemId, string> | null) {
    const mk = (k: string, e: HTMLElement) => (this.q[k] = e);
    this.el = h('div', { className: 'hud' },
      h('div', { className: 'hud-place' }, h('div', { className: 'big' }, mk('place', h('b', {}, '1')), mk('ord', h('sup', {}, 'st')), mk('of', h('span', {}, '/8'))), mk('board', h('ol', {}))),
      h('div', { className: 'hud-item' }, mk('slot', h('div', { className: 'slot' }, mk('icon', h('img', { alt: '' })), mk('count', h('em', {})))), mk('itemName', h('p', {}))),
      h('div', { className: 'hud-time' }, mk('time', h('b', {}, '0:00.00')), h('div', { className: 'pts' }, mk('score', h('b', {}, '0')), h('span', {}, 'trick points'))),
      h('div', { className: 'hud-map' }, mk('map', h('div', { className: 'line' }))),
      h('div', { className: 'hud-low' }, h('div', { className: 'speed' }, mk('speed', h('b', {}, '0')), h('span', {}, 'km/h')), mk('meter', h('div', { className: 'meter' }, mk('fill', h('i', {})))), h('span', { className: 'cap' }, 'Boost')),
      mk('trick', h('div', { className: 'hud-trick' })),
      mk('live', h('div', { className: 'hud-live' })),
      mk('warn', h('div', { className: 'hud-warn', role: 'status' })),
      mk('count3', h('div', { className: 'hud-count' })),
      mk('feed', h('div', { className: 'hud-feed' })),
      mk('tip', h('div', { className: 'hud-tip' })),
      mk('tags', h('div', { className: 'hud-tags' })),
    );
  }
  private text(k: string, v: string) {
    if (this.last[k] === v) return;
    this.last[k] = v;
    this.q[k].textContent = v;
  }
  begin(roster: RosterEntry[], me: number) {
    this.rows.clear();
    this.dots.clear();
    this.q.board.replaceChildren();
    this.q.map.replaceChildren();
    this.q.feed.replaceChildren();
    this.q.warn.classList.remove('on');
    this.q.trick.className = 'hud-trick';
    this.setItem('none', 0);
    for (const r of roster) {
      const vars = { '--c': OUTFITS[r.outfit].css };
      const li = h('li', { className: r.slot === me ? 'me' : '', vars }, h('i', {}), r.name);
      this.rows.set(r.slot, li);
      this.q.board.append(li);
      const dot = h('i', { className: r.slot === me ? 'me' : '', vars });
      this.dots.set(r.slot, dot);
      this.q.map.append(dot);
    }
    this.text('of', `/${roster.length}`);
  }
  tag(slot: number, name: string, outfit: number): HTMLElement {
    const e = h('div', { className: 'tag', vars: { '--c': OUTFITS[outfit].css } }, name);
    e.dataset.slot = String(slot);
    this.q.tags.append(e);
    return e;
  }
  clearTags() {
    this.q.tags.replaceChildren();
  }

  frame(f: HudFrame, now: number) {
    this.text('place', String(f.place));
    this.text('ord', ordinal(f.place));
    this.text('time', clock(f.time));
    this.text('score', num(f.score));
    this.text('speed', String(Math.round(f.speed * 3.6)));
    this.q.fill.style.transform = `scaleX(${f.boost.toFixed(3)})`;
    this.q.meter.classList.toggle('hot', f.boosting);
    f.order.forEach((s, i) => {
      const r = this.rows.get(s);
      if (r) r.style.transform = `translateY(${i * 100}%)`;
    });
    for (const [s, d] of f.progress) {
      const e = this.dots.get(s);
      if (e) e.style.top = `${Math.min(100, Math.max(0, (d / COURSE_LENGTH) * 100)).toFixed(2)}%`;
    }
    this.q.live.classList.toggle('on', !!f.live);
    if (f.live) this.text('live', `${f.live.text}  ${num(f.live.points)}`);
    // Roulette.
    if (this.rollUntil > now) {
      const step = Math.floor(now * 14);
      if (step !== this.rollStep) {
        this.rollStep = step;
        const pool = itemOdds(f.total > 1 ? (f.place - 1) / (f.total - 1) : 0.5);
        this.icon(pool[step % pool.length][0]);
        this.onTick();
      }
    } else if (this.rollUntil) {
      this.rollUntil = 0;
      this.reveal();
    }
    if (this.trickTimer && now > this.trickTimer) {
      this.trickTimer = 0;
      this.q.trick.classList.remove('on');
    }
    if (this.warnTimer && now > this.warnTimer) {
      this.warnTimer = 0;
      this.q.warn.classList.remove('on');
    }
  }
  private icon(i: ItemId) {
    const src = this.icons()?.[i];
    const img = this.q.icon as HTMLImageElement;
    if (src) img.src = src;
    img.style.visibility = i === 'none' ? 'hidden' : 'visible';
  }
  private reveal() {
    this.q.slot.classList.remove('rolling');
    this.q.slot.classList.toggle('full', this.item !== 'none');
    this.icon(this.item);
    this.q.itemName.textContent = ITEM_INFO[this.item].name;
  }
  roll(item: ItemId, count: number, until: number) {
    this.item = item;
    this.rollUntil = until;
    this.q.slot.classList.add('rolling');
    this.q.itemName.textContent = '';
    this.q.count.textContent = count > 1 ? `×${count}` : '';
  }
  setItem(item: ItemId, count: number) {
    this.item = item;
    this.rollUntil = 0;
    this.q.count.textContent = count > 1 ? `×${count}` : '';
    this.reveal();
  }
  trick(t: TrickResult) {
    const e = this.q.trick;
    e.replaceChildren(h('span', {}, t.name), h('b', {}, `+${num(t.points)}`), t.combo > 1 ? h('em', {}, `${t.combo}× combo`) : '', t.quality === 0 ? h('em', { className: 'bad' }, 'Sketchy') : '');
    e.classList.remove('on');
    void e.offsetWidth;
    e.classList.add('on');
    this.trickTimer = performance.now() / 1000 + 1.9;
  }
  warn(text: string, sub: string, kind: 'red' | 'blue' | 'ice' | 'good', secs: number) {
    const e = this.q.warn;
    e.className = `hud-warn on ${kind}`;
    e.replaceChildren(h('b', {}, text), sub ? h('span', {}, sub) : '');
    this.warnTimer = performance.now() / 1000 + secs;
  }
  count(t: string) {
    const e = this.q.count3;
    e.textContent = t;
    e.classList.remove('pop');
    void e.offsetWidth;
    if (t) e.classList.add('pop');
  }
  feed(...parts: (string | { name: string; outfit: number } | { item: ItemId })[]) {
    const line = h('div', {}, parts.map((p) =>
      typeof p === 'string' ? p : 'name' in p ? h('b', { vars: { '--c': OUTFITS[p.outfit].css } }, p.name) : h('img', { src: this.icons()?.[p.item] ?? '', alt: ITEM_INFO[p.item].name })));
    this.q.feed.append(line);
    while (this.q.feed.childElementCount > 5) this.q.feed.firstElementChild!.remove();
    setTimeout(() => line.remove(), 5200);
  }
  tip(t: string) {
    this.q.tip.textContent = t;
    this.q.tip.classList.toggle('on', !!t);
  }
}
export const itemIndex = (i: number): ItemId => ITEMS[i] ?? 'none';
