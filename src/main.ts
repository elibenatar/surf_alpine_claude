import './ui/style.css';
import { Game } from './game';

const canvas = document.querySelector<HTMLCanvasElement>('#gl')!;
async function start() {
  // Banner and board graphics are drawn to canvas, so the display face must be ready first.
  await Promise.race([
    Promise.all(['900 40px', 'italic 900 40px', 'italic 800 40px'].map((f) => document.fonts.load(`${f} "Sofia Sans Extra Condensed Variable"`))),
    new Promise((r) => setTimeout(r, 2500)),
  ]);
  const game = new Game(canvas);
  if (new URLSearchParams(location.search).has('debug')) (window as unknown as { game: Game }).game = game;
  await game.boot();
}
start().catch((e) => {
  console.error(e);
  const p = document.createElement('p');
  p.className = 'err';
  p.style.cssText = 'position:fixed;inset:auto 16px 16px;z-index:50';
  p.textContent = 'Surf Alpine needs WebGL 2. Update your browser or turn on hardware acceleration, then reload.';
  document.body.append(p);
});
