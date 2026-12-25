import * as THREE from 'three';
import { clamp, clamp01, damp, fbm, lerp, smoothstep } from '../core/math';
import { Mode } from '../sim/rider';
import { F, type RiderState } from '../sim/state';
import { U, std } from './atmo';
import { ellipsoid, limb, roundBox, smin, surfaceNets } from './sculpt';
import { canvasTexture } from './textures';

// The rider stands across the board: nose is -Z, the chest faces +X (regular stance).
type V3 = [number, number, number];
const REST: Record<string, V3> = {
  pelvis: [0, 0.95, 0], spine: [0, 1.1, 0], chest: [0, 1.27, 0], head: [0.005, 1.55, 0],
  shL: [0, 1.43, -0.175], elL: [-0.01, 1.235, -0.4], wrL: [0.02, 1.04, -0.595],
  shR: [0, 1.43, 0.175], elR: [-0.01, 1.235, 0.4], wrR: [0.02, 1.04, 0.595],
  hpL: [0, 0.9, -0.1], knL: [0.035, 0.51, -0.18], anL: [0, 0.12, -0.255],
  hpR: [0, 0.9, 0.1], knR: [0.035, 0.51, 0.18], anR: [0, 0.12, 0.255],
};
const BONES = ['pelvis', 'spine', 'chest', 'head', 'armL', 'foreL', 'handL', 'armR', 'foreR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'] as const;
type Bone = (typeof BONES)[number];
const BI = Object.fromEntries(BONES.map((b, i) => [b, i])) as Record<Bone, number>;
const ORIGIN: Record<Bone, V3> = {
  pelvis: REST.pelvis, spine: REST.spine, chest: REST.chest, head: REST.head,
  armL: REST.shL, foreL: REST.elL, handL: REST.wrL, armR: REST.shR, foreR: REST.elR, handR: REST.wrR,
  thighL: REST.hpL, shinL: REST.knL, footL: REST.anL, thighR: REST.hpR, shinR: REST.knR, footR: REST.anR,
};
const SEG: Record<Bone, [V3, V3, number]> = {
  pelvis: [[0, 0.8, 0], [0, 1.0, 0], 0.13], spine: [[0, 1.06, 0], [0, 1.16, 0], 0.13], chest: [[0, 1.25, 0], [0, 1.45, 0], 0.13], head: [[0, 1.6, 0], [0, 1.72, 0], 0.1],
  armL: [REST.shL, REST.elL, 0.05], foreL: [REST.elL, REST.wrL, 0.05], handL: [REST.wrL, [0.03, 0.95, -0.68], 0.05],
  armR: [REST.shR, REST.elR, 0.05], foreR: [REST.elR, REST.wrR, 0.05], handR: [REST.wrR, [0.03, 0.95, 0.68], 0.05],
  thighL: [REST.hpL, REST.knL, 0.07], shinL: [REST.knL, REST.anL, 0.06], footL: [[0, 0.06, -0.255], [0.1, 0.06, -0.255], 0.05],
  thighR: [REST.hpR, REST.knR, 0.07], shinR: [REST.knR, REST.anR, 0.06], footR: [[0, 0.06, 0.255], [0.1, 0.06, 0.255], 0.05],
};
const HAND: Record<'L' | 'R', V3> = { L: [0.03, 0.965, -0.672], R: [0.03, 0.965, 0.672] };

function skin(g: THREE.BufferGeometry, allow: Bone[], soft = 0.028): THREE.BufferGeometry {
  const p = g.attributes.position;
  const si = new Uint16Array(p.count * 4);
  const sw = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const w = allow.map((b) => {
      const [a, c, r] = SEG[b];
      return { b: BI[b], d: limb(x, y, z, a, c, r, r) };
    });
    const min = Math.min(...w.map((q) => q.d));
    const top = w.map((q) => ({ b: q.b, w: Math.exp(-(q.d - min) / soft) })).sort((a, b) => b.w - a.w).slice(0, 4);
    const sum = top.reduce((a, b) => a + b.w, 0);
    top.forEach((q, k) => {
      si[i * 4 + k] = q.b;
      sw[i * 4 + k] = q.w / sum;
    });
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  g.setAttribute('rest', g.attributes.position.clone());
  return g;
}

const near = (y: number, c: number, w: number) => Math.exp(-(((y - c) / w) ** 2));
/** Gathered fabric: ripples that bunch around joints and hems. */
function folds(x: number, y: number, z: number, joints: V3[], amt: number, seed: number): number {
  let k = 0.25;
  for (const j of joints) k += Math.exp(-((x - j[0]) ** 2 + (y - j[1]) ** 2 + (z - j[2]) ** 2) / 0.014);
  const n = fbm(x * 9 + z * 5, y * 21 + z * 9, seed, 3);
  return n * amt * Math.min(k, 1.3);
}

let cache: Record<string, THREE.BufferGeometry> | null = null;
function geometries(): Record<string, THREE.BufferGeometry> {
  if (cache) return cache;
  const h = 0.0165;
  const torso: Bone[] = ['pelvis', 'spine', 'chest'];
  const jacket = surfaceNets((x, y, z) => {
    const az = Math.abs(z);
    // Relaxed freeride cut: broad shoulders, boxy waist, dropped hem.
    const t = clamp01((y - 0.8) / 0.62);
    const rx = 0.145 + 0.02 * near(y, 1.28, 0.16) + 0.02 * near(y, 0.8, 0.1);
    const rz = 0.175 + 0.045 * t * t + 0.02 * near(y, 0.8, 0.1);
    const body = Math.max((Math.hypot(x / rx, z / rz) - 1) * 0.15, 0.785 - y, y - 1.4);
    let d = smin(body, ellipsoid(x, y, z, [0, 1.4, 0], [0.125, 0.115, 0.235]), 0.09);
    const s = z < 0 ? 'L' : 'R';
    d = smin(d, limb(x, y, z, REST[`sh${s}`], REST[`el${s}`], 0.082, 0.07), 0.055);
    d = smin(d, limb(x, y, z, REST[`el${s}`], REST[`wr${s}`], 0.07, 0.056), 0.03);
    // Hood bundled behind the neck, high collar in front.
    d = smin(d, ellipsoid(x, y, z, [-0.115, 1.475, 0], [0.085, 0.075, 0.125]), 0.05);
    d = smin(d, Math.max(Math.hypot(x * 1.02, z) - 0.092, Math.abs(y - 1.5) - 0.055), 0.03);
    d += folds(x, y, z, [REST.elL, REST.elR, [0, 0.98, 0], REST.shL, REST.shR], 0.021, 5);
    d += 0.006 * Math.sin(y * 95) * smoothstep(0.9, 1.0, y) * (1 - smoothstep(1.3, 1.4, y)) * (az < 0.24 ? 1 : 0) * 0.55;
    return d;
  }, [-0.26, 0.72, -0.72], [0.24, 1.6, 0.72], h);
  const pants = surfaceNets((x, y, z) => {
    const s = z < 0 ? 'L' : 'R';
    let d = ellipsoid(x, y, z, [0, 0.9, 0], [0.142, 0.13, 0.172]);
    d = smin(d, limb(x, y, z, REST[`hp${s}`], REST[`kn${s}`], 0.112, 0.092), 0.06);
    d = smin(d, limb(x, y, z, REST[`kn${s}`], [0, 0.2, z < 0 ? -0.245 : 0.245], 0.092, 0.107), 0.03);
    d += folds(x, y, z, [REST.knL, REST.knR, [0, 0.24, -0.25], [0, 0.24, 0.25], [0.05, 0.86, 0]], 0.027, 8);
    return Math.max(d, 0.155 - y);
  }, [-0.24, 0.12, -0.42], [0.24, 1.08, 0.42], h);
  const boots = surfaceNets((x, y, z) => {
    const c = z < 0 ? -0.255 : 0.255;
    let d = roundBox(x, y, z, [0.035, 0.075, c], [0.155, 0.055, 0.058], 0.05);
    d = smin(d, limb(x, y, z, [-0.03, 0.1, c], [-0.02, 0.25, c * 0.98], 0.068, 0.078), 0.05);
    d = Math.max(d, 0.032 - y);
    // Straps.
    const st = Math.max(Math.abs((x - 0.075) * 0.8 + (y - 0.12) * 0.6) - 0.02, d - 0.012, 0.06 - y);
    return Math.min(d, st);
  }, [-0.17, 0.0, -0.38], [0.25, 0.36, 0.38], 0.0125);
  const gloves = surfaceNets((x, y, z) => {
    const s = z < 0 ? 'L' : 'R';
    const q = HAND[s];
    const dir = z < 0 ? -1 : 1;
    let d = ellipsoid(x, y, z, q, [0.036, 0.07, 0.062]);
    d = smin(d, limb(x, y, z, REST[`wr${s}`], [0.025, 1.0, 0.635 * dir], 0.058, 0.047), 0.03);
    d = smin(d, limb(x, y, z, [0.05, 0.99, 0.64 * dir], [0.085, 0.95, 0.655 * dir], 0.021, 0.018), 0.02);
    return d;
  }, [-0.08, 0.84, -0.8], [0.15, 1.13, 0.8], 0.0125);
  const helmet = surfaceNets((x, y, z) => {
    let d = ellipsoid(x, y, z, [-0.005, 1.715, 0], [0.135, 0.125, 0.112]);
    d = Math.max(d, -ellipsoid(x, y, z, [0.13, 1.64, 0], [0.11, 0.105, 0.12]));
    d = Math.max(d, 1.595 + Math.max(0, x) * 0.6 - y);
    d = smin(d, Math.max(roundBox(x, y, z, [0.1, 1.755, 0], [0.055, 0.012, 0.08], 0.01), 0), 0.03);
    for (const s of [-1, 1]) d = smin(d, ellipsoid(x, y, z, [-0.015, 1.625, 0.098 * s], [0.045, 0.055, 0.028]), 0.02);
    // Vents.
    for (const o of [-0.045, 0, 0.045]) d = Math.max(d, -roundBox(x, y, z, [-0.03, 1.84, o], [0.05, 0.016, 0.009], 0.006));
    return d;
  }, [-0.17, 1.55, -0.16], [0.18, 1.87, 0.16], 0.0105);
  const face = surfaceNets((x, y, z) => {
    let d = ellipsoid(x, y, z, [0.012, 1.655, 0], [0.105, 0.115, 0.088]);
    d = smin(d, limb(x, y, z, [0.0, 1.47, 0], [0.01, 1.6, 0], 0.078, 0.07), 0.05);
    return d + 0.005 * Math.sin(y * 120 + Math.sin(z * 20) * 1.5) * smoothstep(1.64, 1.6, y);
  }, [-0.13, 1.4, -0.12], [0.14, 1.79, 0.12], 0.0125);
  const lens = surfaceNets((x, y, z) => {
    let d = Math.abs(ellipsoid(x, y, z, [0.012, 1.685, 0], [0.128, 0.13, 0.112])) - 0.006;
    d = Math.max(d, Math.abs(y - 1.69) - 0.041 + Math.max(0, 0.02 - Math.abs(z)) * 0.5, 0.055 - x);
    return d;
  }, [0.03, 1.62, -0.13], [0.17, 1.76, 0.13], 0.0085);
  const strap = surfaceNets((x, y, z) => {
    const d = Math.abs(ellipsoid(x, y, z, [0.0, 1.7, 0], [0.142, 0.15, 0.12])) - 0.0045;
    return Math.max(d, Math.abs(y - 1.692) - (x > 0.05 ? 0.05 : 0.021), x - 0.075);
  }, [-0.17, 1.62, -0.15], [0.12, 1.77, 0.15], 0.0085);
  const fur = surfaceNets((x, y, z) => {
    const s = z < 0 ? 'L' : 'R';
    let d = ellipsoid(x, y, z, [-0.02, 1.2, 0], [0.235, 0.36, 0.29]);
    d = smin(d, ellipsoid(x, y, z, [0.02, 1.64, 0], [0.16, 0.19, 0.16]), 0.1);
    d = smin(d, limb(x, y, z, REST[`sh${s}`], REST[`el${s}`], 0.125, 0.105), 0.08);
    d = smin(d, limb(x, y, z, REST[`el${s}`], HAND[s], 0.105, 0.115), 0.04);
    d = smin(d, limb(x, y, z, REST[`hp${s}`], REST[`kn${s}`], 0.15, 0.12), 0.08);
    d = smin(d, limb(x, y, z, REST[`kn${s}`], [0.03, 0.09, z < 0 ? -0.255 : 0.255], 0.12, 0.13), 0.04);
    return Math.max(d + 0.02 * fbm(x * 12, y * 12 + z * 7, 4, 3), 0.035 - y);
  }, [-0.36, 0.0, -0.84], [0.32, 1.92, 0.84], 0.024);
  const arms: Bone[] = ['armL', 'foreL', 'armR', 'foreR'];
  cache = {
    jacket: skin(jacket, [...torso, ...arms]),
    pants: skin(pants, ['pelvis', 'thighL', 'shinL', 'thighR', 'shinR']),
    boots: skin(boots, ['footL', 'footR', 'shinL', 'shinR'], 0.016),
    gloves: skin(gloves, ['handL', 'handR', 'foreL', 'foreR'], 0.012),
    helmet: skin(helmet, ['head']), face: skin(face, ['head', 'chest'], 0.03), lens: skin(lens, ['head']), strap: skin(strap, ['head']),
    fur: skin(fur, [...BONES]),
    board: boardGeometry(),
  };
  return cache;
}

const BOARD_L = 0.8;
function boardGeometry(): THREE.BufferGeometry {
  const nz = 48;
  const nx = 6;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const at = (t: number, s: number, top: number): V3 => {
    const z = -BOARD_L + 2 * BOARD_L * t;
    const a = Math.abs(z);
    const tip = Math.max(0, (a - 0.6) / 0.2);
    const w = (0.118 + 0.022 * (a / 0.6) ** 2 * (a < 0.6 ? 1 : 1)) * Math.sqrt(Math.max(0, 1 - tip ** 2.4));
    const rise = Math.max(0, a - 0.55) ** 2 * 2.0 + 0.006 * (1 - (a / 0.55) ** 2) * (a < 0.55 ? 1 : 0);
    return [s * Math.max(w, 0.002), 0.012 + rise + top * 0.012, z];
  };
  for (const top of [1, 0]) {
    const base = pos.length / 3;
    for (let i = 0; i <= nz; i++)
      for (let j = 0; j <= nx; j++) {
        pos.push(...at(i / nz, (j / nx) * 2 - 1, top));
        uv.push(top ? j / nx / 2 : 0.5 + j / nx / 2, i / nz);
      }
    for (let i = 0; i < nz; i++)
      for (let j = 0; j < nx; j++) {
        const a = base + i * (nx + 1) + j;
        const b = a + nx + 1;
        if (top) idx.push(a, b, a + 1, a + 1, b, b + 1);
        else idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
  }
  for (const s of [-1, 1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= nz; i++)
      for (const top of [1, 0]) {
        pos.push(...at(i / nz, s, top));
        uv.push(0.499, i / nz);
      }
    for (let i = 0; i < nz; i++) {
      const a = base + i * 2;
      if (s > 0) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export interface Outfit { name: string; a: number; b: number; c: number; pants: number; helmet: number; lens: number; css: string }
export const OUTFITS: Outfit[] = [
  { name: 'Signal', a: 0xe8431a, b: 0x20242c, c: 0xf6f1e6, pants: 0x23262e, helmet: 0xf2f0ea, lens: 0xff7a2a, css: '#ff6a3d' },
  { name: 'Lagoon', a: 0x0f8a95, b: 0xf0c53a, c: 0x0b3e4e, pants: 0x9a8a6c, helmet: 0x14343f, lens: 0x35d6c8, css: '#27c4c9' },
  { name: 'Marigold', a: 0xf0a713, b: 0x5a3a22, c: 0xf8efdc, pants: 0x4a4a3a, helmet: 0x2a2622, lens: 0xffb52e, css: '#ffc23c' },
  { name: 'Fjord', a: 0x1c4fb8, b: 0xe9eef6, c: 0xd9342b, pants: 0xb9bec8, helmet: 0x1a2c58, lens: 0x4b8dff, css: '#5c95ff' },
  { name: 'Moss', a: 0x4c6b34, b: 0xc9b98c, c: 0x26331c, pants: 0x5c4a38, helmet: 0xd8cfb4, lens: 0x9bd04a, css: '#9ccc52' },
  { name: 'Neon', a: 0xe22a7f, b: 0x2be0c8, c: 0x1b1530, pants: 0x1c1a26, helmet: 0xe22a7f, lens: 0xff4fb0, css: '#ff5fae' },
  { name: 'Slate', a: 0x5c6672, b: 0x98f03a, c: 0x22272e, pants: 0x30363e, helmet: 0x181b20, lens: 0x98f03a, css: '#b7c2cf' },
  { name: 'Plum', a: 0x6a2f8f, b: 0xf08a4b, c: 0xe9dff2, pants: 0x2a2036, helmet: 0xf08a4b, lens: 0xb070ff, css: '#b884ff' },
];

const FABRIC = {
  vertexPars: 'attribute vec3 rest; varying vec3 vRest;',
  vertexMain: 'vRest = rest;',
  // Bump lives in the garment's own space so it rides along with the body.
  normal: `{
    vec2 q = vec2(vRest.x + vRest.z, vRest.y);
    vec2 w = texture2D(uDetail, q * 1.9).rg * 2.0 - 1.0;
    vec2 k = texture2D(uDetail, q * 14.0).rg * 2.0 - 1.0;
    normal = normalize(normal + (viewMatrix * vec4(w.x * 0.32 + k.x * 0.10, w.y * 0.32 + k.y * 0.10, w.x * 0.22, 0.0)).xyz);
  }`,
};
function makeRiderMaterials(o: Outfit) {
  const sun = { uSunVis: { value: 1 } };
  const own: { dispose(): void }[] = [];
  const m = <T extends THREE.Material>(x: T) => (own.push(x), x);
  const col = (h: number) => ({ value: new THREE.Color(h) });
  const sv = { sunVis: 'uSunVis' };
  const jacket = m(std({ roughness: 0.78 }, {
    ...FABRIC, ...sv, key: 'jacket', uniforms: { ...sun, uA: col(o.a), uB: col(o.b), uC: col(o.c) },
    fragPars: 'varying vec3 vRest; uniform vec3 uA, uB, uC; uniform float uSunVis;',
    color: `{
      vec3 r = vRest; float az = abs(r.z);
      float slant = r.y + az * 0.55;
      vec3 c = uA;
      c = mix(c, uB, smoothstep(1.375, 1.381, slant) * step(az, 0.3));
      c = mix(c, uC, smoothstep(1.345, 1.351, slant) * (1.0 - smoothstep(1.375, 1.381, slant)) * step(az, 0.3));
      c = mix(c, uB, smoothstep(0.40, 0.405, az));
      c = mix(c, uC, smoothstep(0.385, 0.39, az) * (1.0 - smoothstep(0.40, 0.405, az)));
      // Zip, pocket zips and hem seam.
      float zip = smoothstep(0.006, 0.003, az) * step(0.0, r.x);
      float pk = smoothstep(0.005, 0.002, abs(az - 0.10 - (r.y - 0.98) * 0.25)) * step(0.93, r.y) * step(r.y, 1.06) * step(0.0, r.x);
      float hem = smoothstep(0.004, 0.001, abs(r.y - 0.825)) * step(az, 0.3);
      c *= 1.0 - 0.75 * max(max(zip, pk), hem * 0.6);
      diffuseColor.rgb = c;
    }`,
  }));
  const pants = m(std({ roughness: 0.85 }, {
    ...FABRIC, ...sv, key: 'pants', uniforms: { ...sun, uA: col(o.pants), uB: col(o.a) },
    fragPars: 'varying vec3 vRest; uniform vec3 uA, uB; uniform float uSunVis;',
    color: `{
      vec3 c = uA; float az = abs(vRest.z);
      float pk = max(abs(vRest.y - 0.62) - 0.07, abs(vRest.x) - 0.06);
      c *= 1.0 - 0.45 * smoothstep(0.004, 0.001, abs(pk)) * step(0.17, az);
      // Snow packed into the cuffs.
      float sn = smoothstep(0.30, 0.17, vRest.y + (texture2D(uNoise, vRest.zy * 2.5).g - 0.5) * 0.22);
      c = mix(c, vec3(0.88, 0.92, 0.98), sn * 0.8);
      diffuseColor.rgb = c;
    }`,
  }));
  const simple = (key: string, c: number, p: THREE.MeshStandardMaterialParameters, extra = '') => m(std({ color: c, ...p }, { key, ...sv, uniforms: sun, fragPars: 'varying vec3 vRest; uniform float uSunVis;', vertexPars: FABRIC.vertexPars, vertexMain: FABRIC.vertexMain, color: extra }));
  const boots = simple('boots', 0x1d1f24, { roughness: 0.6 }, 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.94, 1.0), smoothstep(0.56, 0.7, texture2D(uNoise, vRest.xz * 3.0 + vRest.y).g + 0.25 * smoothstep(0.12, 0.03, vRest.y)) * 0.8);');
  const gloves = simple('gloves', 0x24262b, { roughness: 0.8 });
  const helmet = simple('helmet', o.helmet, { roughness: 0.28, metalness: 0.05 }, 'diffuseColor.rgb *= vRest.y > 1.805 && abs(vRest.z) < 0.055 && fract(vRest.z * 22.2 + 0.5) > 0.8 ? 0.4 : 1.0;');
  const face = simple('face', o.c, { roughness: 0.9 }, 'diffuseColor.rgb *= 0.85;');
  const strap = simple('strap', o.b, { roughness: 0.7 }, 'diffuseColor.rgb *= 0.6 + 0.8 * step(0.5, fract(vRest.z * 14.0 + vRest.x * 14.0));');
  const lens = simple('lens', o.lens, { roughness: 0.06, metalness: 0.95, envMapIntensity: 1.7 }, 'diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.brg, smoothstep(1.66, 1.73, vRest.y) * 0.6);');
  const tex = canvasTexture(512, 1024, (g) => {
    const css = (h: number) => `#${h.toString(16).padStart(6, '0')}`;
    const q = g.createLinearGradient(0, 0, 0, 1024);
    q.addColorStop(0, css(o.a));
    q.addColorStop(1, css(o.b));
    g.fillStyle = q;
    g.fillRect(0, 0, 256, 1024);
    g.save();
    g.beginPath();
    g.rect(0, 0, 256, 1024);
    g.clip();
    // Topsheet: a stylised ridge line repeated down the deck.
    for (let k = 0; k < 7; k++) {
      g.fillStyle = k % 2 ? css(o.c) : css(o.b);
      g.globalAlpha = 0.85 - k * 0.07;
      g.beginPath();
      const y = 180 + k * 118;
      g.moveTo(0, y + 60);
      [[40, -20], [80, 30], [128, -70], [170, 10], [205, -30], [256, 40]].forEach(([x, dy]) => g.lineTo(x, y + dy * (k % 2 ? 1 : 0.7)));
      g.lineTo(256, y + 120);
      g.lineTo(0, y + 150);
      g.fill();
    }
    g.restore();
    g.globalAlpha = 1;
    g.fillStyle = css(o.c);
    g.fillRect(256, 0, 256, 1024);
    g.save();
    g.translate(384, 512);
    g.rotate(-Math.PI / 2);
    g.font = 'italic 900 230px "Sofia Sans Extra Condensed Variable", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = css(o.a);
    g.fillText('SURF ALPINE', 0, 10, 940);
    g.restore();
  });
  own.push(tex);
  const board = m(std({ map: tex, roughness: 0.32 }, { key: 'board', ...sv, uniforms: sun, fragPars: 'uniform float uSunVis;' }));
  return { mats: { jacket, pants, boots, gloves, helmet, face, strap, lens }, board, sun, own };
}

/** Rotation taking the rest limb direction (with a bend hint) to a posed one. */
const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
function basisQuat(out: THREE.Quaternion, dir: THREE.Vector3, hint: THREE.Vector3) {
  _y.copy(dir).normalize();
  _z.crossVectors(hint, _y);
  if (_z.lengthSq() < 1e-6) _z.set(0, 0, 1);
  _z.normalize();
  _x.crossVectors(_y, _z);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}
const vec = (a: V3) => new THREE.Vector3(...a);

interface Limb { up: Bone; low: Bone; end: Bone; a: number; b: number; upInv: THREE.Quaternion; lowInv: THREE.Quaternion }
function mkLimb(up: Bone, low: Bone, end: Bone, r: [V3, V3, V3], hint: V3): Limb {
  const [p, q, s] = r.map(vec);
  const d1 = q.clone().sub(p);
  const d2 = s.clone().sub(q);
  return {
    up, low, end, a: d1.length(), b: d2.length(),
    upInv: basisQuat(new THREE.Quaternion(), d1, vec(hint)).invert(), lowInv: basisQuat(new THREE.Quaternion(), d2, vec(hint)).invert(),
  };
}

const YETI_SHELLS = 9;
export class RiderModel {
  root = new THREE.Group();
  private body = new THREE.Group();
  private bones: THREE.Bone[] = [];
  private skeleton: THREE.Skeleton;
  private mats: ReturnType<typeof makeRiderMaterials>;
  private human = new THREE.Group();
  private yeti: THREE.Group | null = null;
  private shield: THREE.Mesh;
  private boardMesh: THREE.Mesh;
  private limbs = {
    armL: mkLimb('armL', 'foreL', 'handL', [REST.shL, REST.elL, REST.wrL], [-1, 0, 0]),
    armR: mkLimb('armR', 'foreR', 'handR', [REST.shR, REST.elR, REST.wrR], [-1, 0, 0]),
    legL: mkLimb('thighL', 'shinL', 'footL', [REST.hpL, REST.knL, REST.anL], [1, 0, 0]),
    legR: mkLimb('thighR', 'shinR', 'footR', [REST.hpR, REST.knR, REST.anR], [1, 0, 0]),
  };
  // Smoothed pose channels.
  private p = { crouch: 0.3, edge: 0, twist: 1, bend: 0.4, fore: 0, air: 0, grab1: 0, grab2: 0, grab3: 0, flail: 0, tuck: 0, slide: 0, spinLook: 0, bob: 0 };
  private bobV = 0;
  private yetiK = 0;
  private lastVy = 0;
  private t = Math.random() * 10;

  constructor(readonly outfit: Outfit) {
    const g = geometries();
    this.mats = makeRiderMaterials(outfit);
    for (const b of BONES) {
      const o = new THREE.Bone();
      o.position.set(...ORIGIN[b]);
      this.bones.push(o);
      this.body.add(o);
    }
    this.body.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(this.bones);
    for (const [k, mat] of Object.entries(this.mats.mats)) this.human.add(this.skinned(g[k], mat));
    this.body.add(this.human);
    this.boardMesh = new THREE.Mesh(g.board, this.mats.board);
    this.boardMesh.castShadow = this.boardMesh.receiveShadow = true;
    this.root.add(this.body, this.boardMesh);
    const sm = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: U.uTime, uNoise: U.uNoise, uK: { value: 0 } },
      vertexShader: 'varying vec3 vN, vP, vL; void main(){ vL = position; vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `varying vec3 vN, vP, vL; uniform sampler2D uNoise; uniform float uTime, uK;
        void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(cameraPosition - vP))), 2.5);
        float c = smoothstep(0.14, 0.0, texture2D(uNoise, vL.zy * 0.12 + vL.x * 0.05).b);
        float a = (0.07 + 0.6 * f + 0.4 * c) * uK * smoothstep(1.5, 5.0, distance(cameraPosition, vP)); gl_FragColor = vec4(mix(vec3(0.35, 0.75, 1.0), vec3(1.0), c) * (0.8 + 1.4 * f), a); }`,
    });
    this.shield = new THREE.Mesh(new THREE.IcosahedronGeometry(1.32, 5), sm);
    this.shield.position.y = 0.95;
    this.shield.visible = false;
    this.shield.renderOrder = 22;
    this.root.add(this.shield);
    this.mats.own.push(sm, this.shield.geometry);
  }
  private skinned(g: THREE.BufferGeometry, m: THREE.Material): THREE.SkinnedMesh {
    const s = new THREE.SkinnedMesh(g, m);
    s.bind(this.skeleton, new THREE.Matrix4());
    s.castShadow = s.receiveShadow = true;
    s.frustumCulled = false;
    return s;
  }
  private makeYeti() {
    const g = geometries().fur;
    const y = new THREE.Group();
    const sun = this.mats.sun;
    for (let i = 0; i <= YETI_SHELLS; i++) {
      const k = i / YETI_SHELLS;
      const mat = std({ roughness: 0.95, color: 0xffffff }, {
        key: 'fur', sunVis: 'uSunVis', uniforms: { ...sun, uShell: { value: k } },
        vertexPars: 'attribute vec3 rest; varying vec3 vRest; uniform float uShell;', vertexMain: 'vRest = rest;',
        vertexTransform: 'transformed += objectNormal * uShell * 0.075 + vec3(0.0, -0.045 * uShell * uShell, 0.0);',
        fragPars: 'varying vec3 vRest; uniform float uShell; uniform float uSunVis;',
        color: `{
          vec3 r = vRest; float n = texture2D(uNoise, vec2(r.z * 2.1 + r.x * 1.3, r.y * 0.9 + r.x)).a * 0.6 + texture2D(uNoise, vec2(r.z * 5.0 + r.x * 4.0, r.y * 2.0)).g * 0.7;
          vec2 f = vec2(r.z / 0.098, (r.y - 1.645) / 0.115); float fc = r.x > 0.0 ? smoothstep(1.1, 0.95, length(f)) : 0.0;
          if (uShell > 0.02 && (n < 0.2 + uShell * 0.62 || fc > 0.3)) discard;
          vec3 c = mix(vec3(0.42, 0.52, 0.66), vec3(0.96, 0.98, 1.0), 0.25 + 0.75 * uShell);
          c = mix(c, vec3(0.16, 0.30, 0.46), fc);
          float eye = smoothstep(0.022, 0.016, length(vec2(abs(r.z) - 0.042, r.y - 1.672)));
          float mouth = smoothstep(0.05, 0.045, length(vec2(r.z, (r.y - 1.585) * 2.2)));
          c = mix(c, vec3(1.0, 0.85, 0.2), eye * fc); c = mix(c, vec3(0.05, 0.02, 0.03), mouth * fc);
          c = mix(c, vec3(1.0), mouth * fc * step(0.5, fract(r.z * 38.0)) * step(1.592, r.y));
          diffuseColor.rgb = c;
        }`,
      });
      this.mats.own.push(mat);
      const s = this.skinned(g, mat);
      s.castShadow = i === 0;
      y.add(s);
    }
    this.body.add(y);
    this.yeti = y;
  }

  setSun(v: number) {
    this.mats.sun.uSunVis.value = v;
  }

  /** Two-bone IK in body space. */
  private solve(l: Limb, from: THREE.Vector3, to: THREE.Vector3, pole: THREE.Vector3): THREE.Vector3 {
    const d = to.clone().sub(from);
    const max = (l.a + l.b) * 0.998;
    if (d.length() > max) d.setLength(max);
    const len = Math.max(d.length(), 0.08);
    const n = d.clone().normalize();
    const c = clamp((l.a * l.a + len * len - l.b * l.b) / (2 * l.a * len), -1, 1);
    const side = pole.clone().addScaledVector(n, -pole.dot(n));
    if (side.lengthSq() < 1e-5) side.set(1, 0, 0);
    side.normalize();
    const mid = from.clone().addScaledVector(n, l.a * c).addScaledVector(side, l.a * Math.sqrt(1 - c * c));
    const end = from.clone().add(d);
    const up = this.bones[BI[l.up]];
    const low = this.bones[BI[l.low]];
    up.position.copy(from);
    basisQuat(up.quaternion, mid.clone().sub(from), side).multiply(l.upInv);
    low.position.copy(mid);
    basisQuat(low.quaternion, end.clone().sub(mid), side).multiply(l.lowInv);
    return end;
  }

  update(s: RiderState, dt: number) {
    this.t += dt;
    const p = this.p;
    const speed = Math.hypot(s.vx, s.vy, s.vz);
    const air = s.mode === Mode.Air;
    const grind = s.mode === Mode.Grind;
    const crash = s.mode === Mode.Crash;
    const big = (s.flags & F.BigAir) !== 0;
    const sw = (s.flags & F.Switch) !== 0 ? -1 : 1;
    const to = (k: keyof typeof p, v: number, r: number) => (p[k] = damp(p[k], v, r, dt));
    // Knees soak up whatever the snow does to the board.
    const jolt = clamp((s.vy - this.lastVy) * 0.02, -0.35, 0.5);
    this.lastVy = s.vy;
    if (!air) this.bobV += jolt * 9;
    this.bobV += (-p.bob * 130 - this.bobV * 14) * dt;
    p.bob = clamp(p.bob + this.bobV * dt, -0.12, 0.42);

    let crouch = 0.34 + 0.34 * s.load + 0.22 * s.tuck + 0.12 * Math.abs(s.edge) + (grind ? 0.12 : 0) + clamp01(speed / 60) * 0.06;
    if (air) crouch = big ? 0.36 + (s.grab ? 0.5 : 0) + s.load * 0.1 : 0.24;
    to('crouch', crouch, air ? 7 : 11);
    to('edge', s.edge, 12);
    to('tuck', air ? 0 : s.tuck, 7);
    to('twist', sw, 6);
    to('air', air && big ? 1 : 0, 6);
    to('grab1', s.grab === 1 ? 1 : 0, 10);
    to('grab2', s.grab === 2 ? 1 : 0, 10);
    to('grab3', s.grab === 3 ? 1 : 0, 10);
    to('flail', crash ? 1 : 0, 10);
    to('slide', grind ? 1 : 0, 8);
    to('fore', s.brake * 0.12 - s.tuck * 0.03, 8);
    const c = clamp01(p.crouch + p.bob);

    // Pelvis: drops with the crouch, sits back on heel turns, drives forward on toe turns.
    const pel = new THREE.Vector3(p.edge * 0.15 - 0.13 * c + 0.02, lerp(0.95, 0.5, c), p.fore * sw + 0.04 * sw * p.tuck * -1);
    const flail = p.flail;
    const wob = Math.sin(this.t * 13) * flail;
    const yaw = p.twist * (0.38 + 0.16 * p.tuck) * (1 - p.slide * 0.3);
    const bend = 0.16 + 0.62 * c + 0.24 * p.tuck - 0.32 * p.edge * (p.edge < 0 ? 0.6 : 0.5) + 0.35 * p.grab1 - 0.55 * p.grab2 + 0.15 * p.grab3 + wob * 0.4;
    const side = -0.1 * p.tuck * sw + 0.32 * p.grab3 - 0.1 * p.grab2;
    // Torso chain: rotate about Y toward the nose, then fold forward (chest faces +X, so forward is about -Z).
    const q = (ry: number, fold: number, lean: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(lean, ry, -fold, 'YXZ'));
    const qPel = q(yaw * 0.45, bend * 0.45, side * 0.3);
    const qSpine = q(yaw * 0.75, bend * 0.75, side * 0.6);
    const qChest = q(yaw * 1.15, bend, side);
    const set = (b: Bone, pos: THREE.Vector3, quat: THREE.Quaternion) => {
      this.bones[BI[b]].position.copy(pos);
      this.bones[BI[b]].quaternion.copy(quat);
    };
    const chain = (from: THREE.Vector3, a: V3, b: V3, r: THREE.Quaternion) => from.clone().add(vec(b).sub(vec(a)).applyQuaternion(r));
    const spine = chain(pel, REST.pelvis, REST.spine, qPel);
    const chest = chain(spine, REST.spine, REST.chest, qSpine);
    const headP = chain(chest, REST.chest, REST.head, qChest);
    set('pelvis', pel, qPel);
    set('spine', spine, qSpine);
    set('chest', chest, qChest);
    // Eyes stay on the fall line, whichever way the shoulders point.
    set('head', headP, q(p.twist * (1.3 - 0.35 * p.slide) - 0.25 * p.edge, 0.02 + bend * 0.12 + 0.2 * p.air + wob * 0.5, 0));

    // Legs.
    const feet: Record<'L' | 'R', THREE.Vector3> = { L: vec(REST.anL), R: vec(REST.anR) };
    for (const k of ['L', 'R'] as const) {
      const z = k === 'L' ? -1 : 1;
      const hip = chain(pel, REST.pelvis, REST[`hp${k}`], qPel);
      this.solve(this.limbs[`leg${k}`], hip, feet[k], new THREE.Vector3(1, 0, z * (0.3 + 0.35 * c)));
      const f = this.bones[BI[`foot${k}`]];
      f.position.copy(feet[k]);
      f.quaternion.setFromAxisAngle(_x.set(0, 1, 0), z * -0.2);
    }
    // Arms: balance by default, blended toward grabs, tuck or flailing.
    const carve = p.edge;
    for (const k of ['L', 'R'] as const) {
      const z = k === 'L' ? -1 : 1;
      const lead = z * -sw; // +1 for the leading arm
      const sh = chain(chest, REST.chest, REST[`sh${k}`], qChest);
      const rest = new THREE.Vector3(0.13 + 0.05 * lead, -0.27 + 0.1 * Math.sin(this.t * 1.7 + z) * 0.2, z * (0.36 + 0.06 * Math.abs(carve))).applyQuaternion(q(yaw * 0.6, bend * 0.4, 0)).add(sh);
      rest.y += carve * z * -0.04 + 0.12 * p.slide;
      const tuckP = new THREE.Vector3(0.2, -0.36, z * 0.13).applyQuaternion(qChest).add(sh);
      const airP = new THREE.Vector3(0.12, 0.04 + 0.12 * Math.sin(this.t * 3 + z), z * 0.47).applyQuaternion(q(yaw * 0.7, bend * 0.2, 0)).add(sh);
      rest.lerp(tuckP, p.tuck * 0.8);
      rest.lerp(airP, p.air * 0.75);
      if (k === 'R') {
        rest.lerp(new THREE.Vector3(0.16, 0.1, 0.05), smooth(p.grab1));
        rest.lerp(new THREE.Vector3(0.0, 0.18, 0.6), smooth(p.grab3));
        rest.lerp(new THREE.Vector3(0.1, 1.55, 0.72), smooth(p.grab2) * 0.8);
      } else {
        rest.lerp(new THREE.Vector3(-0.17, 0.1, -0.08), smooth(p.grab2));
        rest.lerp(new THREE.Vector3(0.1, 1.35, -0.75), smooth(p.grab1 + p.grab3) * 0.8);
      }
      if (flail > 0.01) rest.lerp(new THREE.Vector3(0.25 * Math.sin(this.t * 11 + z), 1.35 + 0.35 * Math.cos(this.t * 9 + z * 2), z * 0.62), flail);
      const end = this.solve(this.limbs[`arm${k}`], sh, rest, new THREE.Vector3(-0.8, -0.55, z * 0.35));
      const hb = this.bones[BI[`hand${k}`]];
      hb.position.copy(end);
      hb.quaternion.copy(this.bones[BI[`fore${k}`]].quaternion);
    }

    // Yeti takes over the rig, scaled up.
    this.yetiK = damp(this.yetiK, (s.flags & F.Yeti) !== 0 ? 1 : 0, 9, dt);
    const isYeti = this.yetiK > 0.35;
    if (isYeti && !this.yeti) this.makeYeti();
    if (this.yeti) this.yeti.visible = isYeti;
    this.human.visible = !isYeti;
    const k = 1 + 0.55 * smooth(this.yetiK);
    this.body.scale.setScalar(k);
    this.boardMesh.scale.set(k * 1.0, 1, 1 + 0.45 * smooth(this.yetiK));

    const sm = this.shield.material as THREE.ShaderMaterial;
    sm.uniforms.uK.value = damp(sm.uniforms.uK.value, (s.flags & F.Shield) !== 0 ? 1 : 0, 9, dt);
    this.shield.visible = sm.uniforms.uK.value > 0.02;
    this.shield.scale.setScalar(0.7 + 0.3 * sm.uniforms.uK.value);
    this.shield.rotation.y = this.t * 0.5;

    // Brief blink after recovering, so everyone can see who cannot be hit.
    const blink = (s.flags & F.Invuln) !== 0 && Math.sin(this.t * 28) > 0.55;
    this.root.visible = !(s.mode === Mode.Reset) && !blink;
  }
  dispose() {
    for (const o of this.mats.own) o.dispose();
    this.skeleton.dispose();
  }
}
const smooth = (t: number) => smoothstep(0, 1, t);

/** Builds geometry ahead of time so the first race does not hitch. */
export const warmRiders = () => void geometries();
