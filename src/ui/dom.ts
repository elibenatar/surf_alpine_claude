type Kid = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Tiny element builder. Strings always become text nodes, so player names cannot inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: (Kid | Kid[])[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'style') Object.assign(e.style, v);
    else if (k === 'vars') for (const [n, x] of Object.entries(v as Record<string, string>)) e.style.setProperty(n, x);
    else if (k in e && k !== 'list') (e as unknown as Props)[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of kids.flat()) if (c) e.append(c);
  return e;
}
export const ordinal = (n: number) => (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');
export const clock = (t: number) => {
  t = Math.max(0, t);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 9.995 ? '0' : ''}${(Math.floor(s * 100) / 100).toFixed(2)}`;
};
export const num = (n: number) => Math.round(n).toLocaleString('en-US');
