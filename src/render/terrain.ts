import * as THREE from 'three';
import { COLS, COURSE_LENGTH, D0, HALF, RUNOUT, type Course } from '../sim/course';
import { clamp, clamp01, dcos, smoothstep } from '../core/math';
import { Bin, U, std, type Patch } from './atmo';

/** Rock look shared by cliffs, boulders and arches. */
export const ROCK_GLSL = /* glsl */ `
uniform vec3 uRockA, uRockB;
uniform float uStrata, uLava, uIceRock;
vec4 rockTex(vec3 p, vec3 n, float s) {
  vec3 w = pow(abs(n), vec3(4.0));
  w /= w.x + w.y + w.z;
  return texture2D(uNoise, p.zy * s) * w.x + texture2D(uNoise, p.xz * s) * w.y + texture2D(uNoise, p.xy * s) * w.z;
}
vec3 rockColor(vec3 p, vec3 n) {
  vec4 a = rockTex(p, n, 0.045);
  vec4 big = rockTex(p, n, 0.0065);
  vec4 b = rockTex(p, n, 0.31);
  float yy = p.y + a.r * 5.0 + big.g * 9.0;
  float bands = 0.5 + 0.3 * sin(yy * 0.9 + sin(yy * 0.23) * 3.0) + 0.2 * sin(yy * 0.21);
  float t = mix(a.r * 1.3 - 0.15, bands, uStrata * 0.75);
  vec3 c = mix(uRockB, uRockA, clamp(t, 0.0, 1.0));
  c *= (0.55 + 0.9 * b.g) * (0.6 + 0.8 * big.r);
  c *= mix(1.0, smoothstep(0.0, 0.16, b.b) * 0.5 + 0.5, 1.0 - uIceRock);
  return c;
}
vec3 rockBump(vec3 p, vec3 n, float amt) {
  float e = 0.35;
  #define RH(q) (rockTex(q, n, 0.021).r * 6.0 + rockTex(q, n, 0.09).r * 1.4 + rockTex(q, n, 0.4).g * 0.35)
  float h0 = RH(p);
  vec3 g = vec3(RH(p + vec3(e, 0.0, 0.0)) - h0, RH(p + vec3(0.0, e, 0.0)) - h0, RH(p + vec3(0.0, 0.0, e)) - h0) / e;
  g -= n * dot(g, n);
  return normalize(n - g * amt);
}
`;

export function terrainPatch(rock: Record<string, THREE.IUniform>, trail: Record<string, THREE.IUniform>, far: boolean): Patch {
  return {
    key: `terrain${far}`,
    uniforms: { ...rock, ...trail },
    vertexPars: /* glsl */ `
      attribute vec4 aux; attribute vec4 aux2;
      varying vec4 vAux; varying vec4 vAux2; varying vec3 vWN;`,
    vertexMain: 'vAux = aux; vAux2 = aux2; vWN = normal;',
    fragPars: /* glsl */ `
      varying vec4 vAux; varying vec4 vAux2; varying vec3 vWN;
      uniform vec3 uSnow, uLamp; uniform float uAsh, uSparkle, uNight;
      uniform sampler2D uTrail; uniform vec3 uTrailPos;
      ${ROCK_GLSL}
      float gRock, gIce, gTrail, gLava, gGroom; vec3 gN;
      float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      vec2 trailAt(vec2 uv){ return texture2D(uTrail, uv).rg; }
      void snowSurface() {
        vec3 p = vAtmoPos;
        vec3 n = normalize(vWN);
        float dist = distance(p, cameraPosition);
        vec4 nz = texture2D(uNoise, p.xz * 0.021);
        vec4 nzL = texture2D(uNoise, p.xz * 0.0031);
        float streak = texture2D(uNoise, vec2(p.x * 0.012 + p.z * 0.017, p.y * 0.004)).r;
        float ledge = texture2D(uNoise, vec2((p.x + p.z) * 0.006, p.y * 0.034)).g;
        float micro = (nzL.r - 0.5) * 0.4 + (nz.r - 0.5) * 0.28 + ((streak - 0.5) * 0.75 + (ledge - 0.5) * 0.5) * smoothstep(0.86, 0.68, n.y);
        // Snow sheds from anything steep; the edge is broken up by noise.
        gRock = smoothstep(0.63, 0.55, n.y + micro);
        gGroom = vAux.x;
        gIce = vAux.y;
        gTrail = 0.0;
        gLava = 0.0;
        float near = exp(-dist * 0.028);
        vec3 bump = vec3(0.0);
        // Wind-packed relief at three scales, calmer on groomed snow.
        vec2 d1 = texture2D(uDetail, p.xz * 0.27).rg * 2.0 - 1.0;
        vec2 d2 = texture2D(uDetail, vec2(p.x * 0.055, p.z * 0.031)).rg * 2.0 - 1.0;
        vec2 d3 = texture2D(uDetail, p.xz * 0.0085).rg * 2.0 - 1.0;
        float rough = 1.0 - 0.72 * gGroom;
        bump.xz += d1 * 0.20 * rough * exp(-dist * 0.02) + d2 * 0.22 * rough * exp(-dist * 0.004) + d3 * ${far ? '0.55' : '0.16'} * rough;
        ${far ? '' : /* glsl */ `
        // Corduroy left by the piste basher.
        float cu = vAux.z * 34.0;
        float aa = 1.0 - smoothstep(0.35, 1.6, fwidth(cu));
        float cord = gGroom * aa * (1.0 - gIce) * smoothstep(0.25, 0.5, nz.g + 0.12);
        bump.x += cos(cu) * 0.23 * cord;
        // Tracks.
        vec2 tuv = (p.xz - uTrailPos.xy) / uTrailPos.z + 0.5;
        tuv.y = 1.0 - tuv.y;
        if (tuv.x > 0.0 && tuv.x < 1.0 && tuv.y > 0.0 && tuv.y < 1.0) {
          float e = 0.075 / uTrailPos.z * 1.4;
          vec2 t0 = trailAt(tuv);
          float hx = dot(trailAt(tuv + vec2(e, 0.0)) - trailAt(tuv - vec2(e, 0.0)), vec2(-1.0, 0.7));
          float hy = dot(trailAt(tuv + vec2(0.0, e)) - trailAt(tuv - vec2(0.0, e)), vec2(-1.0, 0.7));
          float k = exp(-dist * 0.016) * (1.0 - gRock);
          bump.x -= hx * 0.85 * k;
          bump.z += hy * 0.85 * k;
          gTrail = t0.r * k;
          bump.xz += d1 * 0.4 * (t0.r + t0.g) * k;
        }`}
        if (gIce > 0.01) bump = mix(bump, vec3(d2.x, 0.0, d2.y) * 0.05, gIce * 0.9);
        gN = normalize(n + bump);
        if (gRock > 0.01) gN = normalize(mix(gN, rockBump(p, n, ${far ? '0.8' : '1.25'}), gRock));
      }`,
    color: /* glsl */ `
      snowSurface();
      {
        vec3 p = vAtmoPos;
        float grain = texture2D(uDetail, p.xz * 0.9).b;
        float broad = texture2D(uNoise, p.xz * 0.012).r;
        vec3 snow = uSnow * (0.93 + 0.07 * grain) * mix(0.95, 1.0, broad);
        snow *= 1.0 - gTrail * 0.17;
        snow = mix(snow, snow * vec3(0.80, 0.90, 1.0), gTrail * 0.5);
        snow = mix(snow, snow * vec3(0.96, 0.975, 1.0), gGroom * 0.5);
        if (uAsh > 0.0) {
          float a = smoothstep(0.40, 0.58, texture2D(uNoise, p.xz * 0.0165).r + 0.25 * texture2D(uNoise, p.xz * 0.14).g - 0.1);
          snow = mix(snow, vec3(0.09, 0.085, 0.095), a * uAsh * (1.0 - 0.6 * gGroom) * (0.35 + 0.65 * smoothstep(-2.0, 10.0, vAux.w)));
        }
        if (gIce > 0.01) {
          float crack = smoothstep(0.10, 0.0, texture2D(uNoise, p.xz * 0.019).b) + 0.5 * smoothstep(0.08, 0.0, texture2D(uNoise, p.xz * 0.075 + 0.3).b);
          float deep = texture2D(uNoise, p.xz * 0.03).g;
          vec3 ice = mix(vec3(0.10, 0.34, 0.50), vec3(0.36, 0.66, 0.80), deep);
          ice = mix(ice, vec3(0.75, 0.90, 0.97), clamp(crack, 0.0, 1.0) * 0.6);
          snow = mix(snow, ice, gIce * 0.86);
        }
        vec3 rock = vec3(0.0);
        if (gRock > 0.0) rock = rockColor(p, normalize(vWN));
        diffuseColor.rgb = mix(snow, rock, gRock);
        if (uLava > 0.0) {
          float seam = texture2D(uNoise, p.xz * 0.011 + 0.13).b;
          float where = smoothstep(4.0, 13.0, vAux.w) * smoothstep(0.50, 0.62, texture2D(uNoise, p.xz * 0.0052).r);
          gLava = smoothstep(0.055, 0.0, seam) * where;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.03, 0.03), smoothstep(0.17, 0.03, seam) * where);
        }
        diffuseColor.rgb *= mix(1.0, 0.72 + 0.28 * vAux2.w, ${far ? '0.0' : '1.0'});
      }`,
    rough: 'roughnessFactor = mix(mix(0.82, 0.9, gRock), 0.13, gIce * (1.0 - gRock)); roughnessFactor = mix(roughnessFactor, 0.6, gTrail * 0.5);',
    normal: 'normal = normalize((viewMatrix * vec4(gN, 0.0)).xyz);',
    emissive: /* glsl */ `
      {
        vec3 p = vAtmoPos;
        vec3 V = normalize(cameraPosition - p);
        float dist = distance(p, cameraPosition);
        float vis = vAux2.w * (1.0 - gRock);
        // Light scattered inside the snowpack softens the terminator and glows when backlit.
        float ndl = dot(gN, uSunDir);
        float wrap = clamp((ndl + 0.35) / 1.35, 0.0, 1.0) - clamp(ndl, 0.0, 1.0);
        totalEmissiveRadiance += diffuseColor.rgb * uSunColor * wrap * vec3(0.05, 0.075, 0.10) * vis * (1.0 - gIce);
        // Ice crystals catching the sun.
        if (dist < 70.0) {
          float lod = exp2(floor(log2(max(dist, 3.0) / 3.0)));
          vec2 c = p.xz * 105.0 / lod;
          vec2 id = floor(c);
          float r = h21(id);
          vec3 fn = normalize(gN + (vec3(h21(id + 17.0), h21(id + 41.0), h21(id + 73.0)) - 0.5) * 1.5);
          float g = pow(max(dot(fn, normalize(V + uSunDir)), 0.0), 420.0) * step(0.55, r);
          g *= smoothstep(0.5, 0.2, length(fract(c) - 0.5));
          totalEmissiveRadiance += uSunColor * g * uSparkle * vis * smoothstep(70.0, 25.0, dist);
        }
        totalEmissiveRadiance += diffuseColor.rgb * uLamp * vAux2.r;
        if (gLava > 0.0) totalEmissiveRadiance += vec3(5.0, 1.1, 0.12) * gLava * (0.75 + 0.45 * sin(uTime * 0.9 + p.x * 0.2 + p.z * 0.13));
      }`,
    // Baked tree shade only takes over where the real shadow map runs out.
    sunVis: '(vAux2.w * mix(1.0, vAux2.g, smoothstep(uShadowFar * 0.75, uShadowFar, distance(vAtmoPos, uFocus))))',
  };
}

export function makeMaterials(course: Course, trail: Record<string, THREE.IUniform>, bin: Bin) {
  const L = course.biome.look;
  const rock = {
    uRockA: { value: new THREE.Color(L.rockA) }, uRockB: { value: new THREE.Color(L.rockB) }, uStrata: { value: L.strata },
    uLava: { value: L.lava }, uIceRock: { value: course.biomeId === 'glacier' ? 1 : 0 },
    uSnow: { value: new THREE.Color(L.snowTint) }, uAsh: { value: L.ash }, uSparkle: { value: L.stars > 0.5 ? 5 : 2.6 }, uNight: { value: L.stars },
    uLamp: { value: course.biome.gen.props.includes('lamp') ? new THREE.Color(1, 0.8, 0.55) : new THREE.Color(1, 0.52, 0.2) },
  };
  const near = bin.add(std({ color: 0xffffff, roughness: 0.85 }, terrainPatch(rock, trail, false)));
  const far = bin.add(std({ color: 0xffffff, roughness: 0.9 }, terrainPatch(rock, trail, true)));
  const boulder = bin.add(std({ color: 0xffffff, roughness: 0.9 }, {
    key: 'boulder',
    uniforms: rock,
    vertexPars: 'attribute float iSun; varying float vSun; varying vec3 vWN;',
    vertexMain: `
      vSun = iSun;
      vec3 on = normal;
      #ifdef USE_INSTANCING
        on = mat3(instanceMatrix) * on;
      #endif
      vWN = normalize(mat3(modelMatrix) * on);`,
    fragPars: `varying float vSun; varying vec3 vWN; uniform vec3 uSnow; ${ROCK_GLSL} vec3 gN; float gS;`,
    color: `{
      vec3 n = normalize(vWN);
      gN = rockBump(vAtmoPos, n, 1.4);
      gS = smoothstep(0.45, 0.75, n.y + (texture2D(uNoise, vAtmoPos.xz * 0.16).r - 0.5) * 0.7);
      vec3 rk = rockColor(vAtmoPos, n);
      if (uIceRock > 0.5) rk = mix(rk, vec3(0.42, 0.78, 0.92), 0.35 * smoothstep(0.2, -0.5, n.y));
      diffuseColor.rgb = mix(rk, uSnow * 0.95, gS);
      gN = normalize(mix(gN, n, gS * 0.8));
    }`,
    rough: 'roughnessFactor = mix(mix(0.9, 0.32, uIceRock), 0.85, gS);',
    normal: 'normal = normalize((viewMatrix * vec4(gN, 0.0)).xyz);',
    sunVis: 'vSun',
  }));
  return { near, far, boulder, rock };
}

const CHUNK = 64;
const LODS = [1, 2, 4, 8];

/** Soft self-shadowing of the terrain toward the sun, 0 (shaded) .. 1. */
export class SunMap {
  private a: Float32Array;
  private rows: number;
  private cols: number;
  constructor(readonly course: Course) {
    const s = U.uSunDir.value;
    this.rows = Math.ceil(course.rows / 2) + 1;
    this.cols = HALF + 1;
    this.a = new Float32Array(this.rows * this.cols);
    const hl = Math.hypot(s.x, s.z) || 1e-3;
    const tan = s.y / hl;
    const sx = s.x / hl;
    const sz = s.z / hl;
    const steps = [2, 5, 9, 15, 24, 36, 52, 75, 105];
    for (let r = 0; r < this.rows; r++) {
      const d = Math.min(D0 + r * 2, D0 + course.rows - 1);
      const cx = course.centerX(d);
      for (let c = 0; c < this.cols; c++) {
        const x = cx + c * 2 - HALF;
        const y = course.terrainAt(x, -d);
        let v = 1;
        for (const t of steps) {
          const clear = (y + 0.3 + tan * t - course.terrainAt(x + sx * t, -d + sz * t)) / (t * 0.05 + 0.4);
          if (clear < v) v = clear;
          if (v <= -1) break;
        }
        this.a[r * this.cols + c] = clamp01(v * 0.5 + 0.5);
      }
    }
  }
  at(x: number, z: number): number {
    const d = -z;
    const r = clamp((d - D0) / 2, 0, this.rows - 1.01);
    const c = clamp((x - this.course.centerX(d) + HALF) / 2, 0, this.cols - 1.01);
    const ri = Math.floor(r);
    const ci = Math.floor(c);
    const f = r - ri;
    const g = c - ci;
    const i = ri * this.cols + ci;
    const A = this.a;
    return (A[i] * (1 - g) + A[i + 1] * g) * (1 - f) + (A[i + this.cols] * (1 - g) + A[i + this.cols + 1] * g) * f;
  }
}

interface Chunk { mesh: THREE.Mesh; mid: THREE.Vector3; lod: number }

export class Terrain {
  group = new THREE.Group();
  private chunks: Chunk[] = [];
  private index: THREE.BufferAttribute[] = [];

  constructor(readonly course: Course, near: THREE.Material, farMat: THREE.Material, sun: SunMap, bin: Bin) {
    const R = CHUNK + 3; // one lowered skirt row at each end hides LOD seams
    for (const s of LODS) {
      const rows = [0];
      for (let r = 0; r <= CHUNK; r += s) rows.push(r + 1);
      rows.push(R - 1);
      const idx: number[] = [];
      for (let i = 0; i < rows.length - 1; i++)
        for (let c = 0; c < COLS - 1; c += s) {
          const a = rows[i] * COLS + c;
          const b = rows[i + 1] * COLS + c;
          idx.push(a, a + s, b, a + s, b + s, b);
        }
      this.index.push(new THREE.BufferAttribute(new Uint16Array(idx), 1));
    }
    const lamps = course.props.filter((p) => p.kind === 'lamp' || p.kind === 'lantern');
    // Tree shade past the reach of the shadow map.
    const shade = new Float32Array(course.rows * COLS).fill(1);
    const sd = U.uSunDir.value;
    const sl = Math.min(3.2, Math.hypot(sd.x, sd.z) / Math.max(0.15, sd.y));
    const hl = Math.hypot(sd.x, sd.z) || 1;
    for (const t of course.trees) {
      if (t.far) continue;
      for (let k = 0; k < 6; k++) {
        const h = 1 + k * 1.5 * t.s;
        const x = t.x - (sd.x / hl) * sl * h;
        const z = t.z - (sd.z / hl) * sl * h;
        const r0 = Math.round(-z - D0);
        const c0 = Math.round(x - course.centerX(-z) + HALF);
        const rad = Math.max(0.8, (2.4 - k * 0.32) * t.s);
        for (let r = r0 - 2; r <= r0 + 2; r++)
          for (let c = c0 - 2; c <= c0 + 2; c++) {
            if (r < 0 || c < 0 || r >= course.rows || c >= COLS) continue;
            const q = Math.hypot(r - r0, c - c0) / rad;
            if (q < 1.2) shade[r * COLS + c] = Math.min(shade[r * COLS + c], 0.45 + 0.55 * smoothstep(0.3, 1.2, q));
          }
      }
    }
    for (let r0 = 0; r0 < course.rows - 1; r0 += CHUNK) {
      const pos = new Float32Array(R * COLS * 3);
      const nor = new Int8Array(R * COLS * 4);
      const aux = new Float32Array(R * COLS * 4);
      const aux2 = new Float32Array(R * COLS * 4);
      const near2 = lamps.filter((l) => -l.z - D0 > r0 - 30 && -l.z - D0 < r0 + CHUNK + 30);
      for (let i = 0; i < R; i++) {
        const rr = i === 0 ? 0 : i === R - 1 ? CHUNK : i - 1;
        const drop = i === 0 || i === R - 1 ? 2.5 : 0;
        const r = Math.min(course.rows - 1, r0 + rr);
        const d = D0 + r;
        const cos = dcos(course.phi[r]);
        const cx = course.cx[r];
        for (let c = 0; c < COLS; c++) {
          const k = i * COLS + c;
          const u = c - HALF;
          const x = cx + u;
          const y = course.H[r * COLS + c];
          pos[k * 3] = x;
          pos[k * 3 + 1] = y - drop;
          pos[k * 3 + 2] = -d;
          const cl = Math.max(0, c - 1);
          const cr = Math.min(COLS - 1, c + 1);
          const ru = Math.max(0, r - 1);
          const rd = Math.min(course.rows - 1, r + 1);
          const gx = (course.H[r * COLS + cr] - course.H[r * COLS + cl]) / (cr - cl);
          // Undo the grid's shear before differencing down the hill.
          const gd = (course.H[rd * COLS + c] - course.H[ru * COLS + c]) / (rd - ru) - gx * ((course.cx[rd] - course.cx[ru]) / (rd - ru));
          const l = 1 / Math.sqrt(gx * gx + gd * gd + 1);
          nor[k * 4] = -gx * l * 127;
          nor[k * 4 + 1] = l * 127;
          nor[k * 4 + 2] = gd * l * 127;
          const e = Math.abs(u) - course.w[r];
          aux[k * 4] = course.groom[r] * (1 - clamp01((e + 1) / 2.5)) * (d > D0 + 20 ? 1 : 0);
          aux[k * 4 + 1] = course.iceAt(x, d, e);
          aux[k * 4 + 2] = u * cos;
          aux[k * 4 + 3] = e;
          let lamp = 0;
          for (const p of near2) {
            const q = (p.x - x) ** 2 + (p.z + d) ** 2;
            const big = p.kind === 'lamp';
            if (q > (big ? 900 : 120)) continue;
            // Lamp heads lean over the piste, so their pool lands inside the edge.
            const ox = big ? p.x - p.side * 4 : p.x;
            const q2 = (ox - x) ** 2 + (p.z + d) ** 2;
            const g = big ? 3.4 / (1 + q2 / 42) ** 1.6 : 1.7 / (1 + q2 / 5) ** 1.5;
            lamp += g;
          }
          aux2[k * 4] = lamp * 0.32;
          aux2[k * 4 + 1] = shade[r * COLS + c];
          aux2[k * 4 + 3] = sun.at(x, -d);
        }
      }
      const g = bin.add(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true));
      g.setAttribute('aux', new THREE.BufferAttribute(aux, 4));
      g.setAttribute('aux2', new THREE.BufferAttribute(aux2, 4));
      g.setIndex(this.index[0]);
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, near);
      m.receiveShadow = true;
      m.castShadow = false;
      m.matrixAutoUpdate = false;
      this.group.add(m);
      this.chunks.push({ mesh: m, mid: g.boundingSphere!.center.clone(), lod: 0 });
    }
    this.buildOuter(farMat, bin);
  }

  private buildOuter(mat: THREE.Material, bin: Bin) {
    const c = this.course;
    const us: number[] = [];
    let step = 8;
    for (let u = 121; u < 1650; u += step) {
      us.push(u);
      step = Math.min(70, step * 1.1);
    }
    const cols = [...us.map((u) => -u).reverse(), -60, 0, 60, ...us];
    const ds: number[] = [];
    for (let d = -760; d < COURSE_LENGTH + RUNOUT + 1000; d += d < D0 - 60 || d > COURSE_LENGTH + RUNOUT + 60 ? 26 : 11) ds.push(d);
    const inGrid = (d: number) => d > D0 + 3 && d < COURSE_LENGTH + RUNOUT - 3;
    this.group.add(this.sheet(cols.length, ds.length, (i, j) => {
      const u = cols[i];
      const d = ds[j];
      const x = c.centerX(d) + u;
      let y = c.outerHeight(x, -d);
      if (Math.abs(u) < 130 && d > D0 - 14 && d < COURSE_LENGTH + RUNOUT + 14) y -= 1.6;
      return [x, y, -d];
    }, (i, j) => Math.abs(cols[i]) <= 121 && Math.abs(cols[i + 1]) <= 121 && inGrid(ds[j]) && inGrid(ds[j + 1]), mat, bin));

    // Distant range, as rings round the middle of the course.
    const mx = c.centerX(COURSE_LENGTH / 2);
    const mz = -COURSE_LENGTH / 2;
    const rings: number[] = [];
    for (let r = 700; r < 15500; r *= 1.045) rings.push(r);
    const seg = 420;
    this.group.add(this.sheet(seg + 1, rings.length, (i, j) => {
      const a = ((i % seg) / seg) * Math.PI * 2;
      const r = rings[j];
      const x = mx + Math.cos(a) * r;
      const z = mz + Math.sin(a) * r;
      const d = -z;
      const u = Math.abs(x - c.centerX(d));
      const inside = u < 1560 && d > -700 && d < COURSE_LENGTH + RUNOUT + 940;
      return [x, c.outerHeight(x, z) - (inside ? 90 : 0), z];
    }, () => false, mat, bin));
  }

  private sheet(nx: number, ny: number, at: (i: number, j: number) => number[], skip: (i: number, j: number) => boolean, mat: THREE.Material, bin: Bin) {
    const pos = new Float32Array(nx * ny * 3);
    const aux = new Float32Array(nx * ny * 4);
    const aux2 = new Float32Array(nx * ny * 4);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        pos.set(at(i, j), k * 3);
        aux[k * 4 + 3] = 40;
        aux2[k * 4 + 1] = 1;
        aux2[k * 4 + 3] = 1;
      }
    const idx: number[] = [];
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        if (skip(i, j)) continue;
        const a = j * nx + i;
        idx.push(a, a + 1, a + nx, a + 1, a + nx + 1, a + nx);
      }
    const g = bin.add(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aux', new THREE.BufferAttribute(aux, 4));
    g.setAttribute('aux2', new THREE.BufferAttribute(aux2, 4));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.matrixAutoUpdate = false;
    return m;
  }

  update(cam: THREE.Vector3, bias: number) {
    for (const c of this.chunks) {
      const dz = Math.max(0, Math.abs(cam.z - c.mid.z) - CHUNK / 2) / bias;
      const lod = dz < 50 ? 0 : dz < 150 ? 1 : dz < 420 ? 2 : 3;
      if (lod !== c.lod) {
        c.lod = lod;
        c.mesh.geometry.setIndex(this.index[lod]);
      }
    }
  }
}
