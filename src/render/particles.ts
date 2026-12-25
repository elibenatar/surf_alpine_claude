import * as THREE from 'three';
import { FOG_GLSL, U, type Bin } from './atmo';
import { puffTexture } from './textures';

/** CPU-simulated billboards: snow spray, impact bursts, avalanche billows. */
export class Particles {
  mesh: THREE.InstancedMesh | THREE.Mesh;
  private n = 0;
  private pos: Float32Array;
  private col: Float32Array;
  private vel: Float32Array;
  private life: Float32Array; // remaining, total, size0, size1
  private phys: Float32Array; // gravity, drag, alpha, rotation
  private inst: THREE.InstancedBufferAttribute;
  private tint: THREE.InstancedBufferAttribute;
  private geo: THREE.InstancedBufferGeometry;
  uniforms = { uTex: { value: null as THREE.Texture | null }, uAmb: { value: new THREE.Color(0.5, 0.55, 0.65) } };

  constructor(readonly cap: number, bin: Bin) {
    this.pos = new Float32Array(cap * 4); // xyz, size
    this.col = new Float32Array(cap * 4); // rgb, alpha
    this.vel = new Float32Array(cap * 3);
    this.life = new Float32Array(cap * 4);
    this.phys = new Float32Array(cap * 4);
    this.uniforms.uTex.value = bin.add(puffTexture());
    this.geo = bin.add(new THREE.InstancedBufferGeometry());
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.inst = new THREE.InstancedBufferAttribute(this.pos, 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.tint = new THREE.InstancedBufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.geo.setAttribute('iPos', this.inst);
    this.geo.setAttribute('iCol', this.tint);
    const mat = bin.add(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, premultipliedAlpha: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { ...U, ...this.uniforms },
      vertexShader: `attribute vec4 iPos, iCol; varying vec2 vUv; varying vec4 vC; varying vec3 vW; varying float vNear;
        void main(){ vUv = position.xy * 0.5 + 0.5; vC = iCol;
          float a = iPos.x * 7.0 + iPos.z * 3.0; float s = sin(floor(a)), c = cos(floor(a));
          vec4 mv = viewMatrix * vec4(iPos.xyz, 1.0);
          vNear = smoothstep(0.4, 2.2, -mv.z);
          mv.xy += mat2(c, s, -s, c) * position.xy * iPos.w; vW = iPos.xyz; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D uTex; uniform vec3 uSunColor, uAmb; varying vec2 vUv; varying vec4 vC; varying vec3 vW; varying float vNear;
        ${FOG_GLSL}
        void main(){ float t = texture2D(uTex, vUv).a; float a = clamp(t * vC.a, 0.0, 1.0) * vNear; if (a < 0.004) discard;
          vec3 v = normalize(vW - cameraPosition); float back = pow(max(dot(v, uSunDir), 0.0), 5.0);
          vec3 l = uAmb + uSunColor * (0.17 + 0.05 * (vUv.y - 0.5) + 0.55 * back * (1.0 - t * 0.6));
          gl_FragColor = vec4(applyAtmo(vC.rgb * l, vW) * a, a); }`,
    }));
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 30;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, alpha: number, gravity = 6, drag = 1.6, r = 1, g = 1, b = 1) {
    let i = this.n;
    if (i >= this.cap) i = Math.floor(Math.random() * this.cap);
    else this.n++;
    this.pos.set([x, y, z, s0], i * 4);
    this.col.set([r, g, b, alpha], i * 4);
    this.vel.set([vx, vy, vz], i * 3);
    this.life.set([life, life, s0, s1], i * 4);
    this.phys.set([gravity, drag, alpha, 0], i * 4);
  }
  burst(p: THREE.Vector3, n: number, speed: number, size: number, life: number, v: THREE.Vector3 | null = null, r = 1, g = 1, b = 1, alpha = 0.8) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const u = Math.random();
      const s = speed * (0.3 + Math.random());
      const h = Math.sqrt(1 - u * u);
      this.emit(p.x, p.y, p.z, Math.cos(a) * h * s + (v?.x ?? 0), u * s + (v?.y ?? 0), Math.sin(a) * h * s + (v?.z ?? 0), life * (0.5 + Math.random() * 0.7), size * (0.3 + Math.random() * 0.4), size * (1.2 + Math.random()), alpha, 7, 2.2, r, g, b);
    }
  }
  update(dt: number) {
    const { pos, vel, life, phys, col } = this;
    let n = this.n;
    for (let i = 0; i < n; i++) {
      life[i * 4] -= dt;
      if (life[i * 4] <= 0) {
        n--;
        if (i !== n) {
          pos.copyWithin(i * 4, n * 4, n * 4 + 4);
          col.copyWithin(i * 4, n * 4, n * 4 + 4);
          vel.copyWithin(i * 3, n * 3, n * 3 + 3);
          life.copyWithin(i * 4, n * 4, n * 4 + 4);
          phys.copyWithin(i * 4, n * 4, n * 4 + 4);
          i--;
        }
        continue;
      }
      const k = Math.exp(-phys[i * 4 + 1] * dt);
      vel[i * 3] *= k;
      vel[i * 3 + 1] = vel[i * 3 + 1] * k - phys[i * 4] * dt;
      vel[i * 3 + 2] *= k;
      pos[i * 4] += vel[i * 3] * dt;
      pos[i * 4 + 1] += vel[i * 3 + 1] * dt;
      pos[i * 4 + 2] += vel[i * 3 + 2] * dt;
      const t = 1 - life[i * 4] / life[i * 4 + 1];
      pos[i * 4 + 3] = life[i * 4 + 2] + (life[i * 4 + 3] - life[i * 4 + 2]) * Math.sqrt(t);
      col[i * 4 + 3] = phys[i * 4 + 2] * (1 - t) * Math.min(1, t * 12);
    }
    this.n = n;
    this.geo.instanceCount = n;
    for (const a of [this.inst, this.tint]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * 4);
      a.needsUpdate = true;
    }
    this.mesh.visible = n > 0;
  }
}

/** Falling flakes (or embers) in a box that travels with the camera. */
export class Snowfall {
  points: THREE.LineSegments;
  uniforms = { uAmount: { value: 0 }, uWind: { value: new THREE.Vector3(1.5, -2.2, 0.8) }, uEmber: { value: 0 }, uVel: { value: new THREE.Vector3() }, uLight: { value: new THREE.Color(1, 1, 1) }, uStorm: { value: 0 } };
  private off = new THREE.Vector3();
  constructor(n: number, bin: Bin) {
    const p = new Float32Array(n * 6);
    const k = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const v = [Math.random(), Math.random(), Math.random()];
      p.set([...v, ...v], i * 6);
      const r = Math.random();
      k.set([0, r, 1, r], i * 4);
    }
    const g = bin.add(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('k', new THREE.BufferAttribute(k, 2));
    // Each flake is a short line stretched along its apparent motion.
    const m = bin.add(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { ...U, ...this.uniforms, uOff: { value: this.off } },
      vertexShader: `attribute vec2 k; uniform vec3 uOff, uVel; uniform float uTime, uAmount, uEmber; varying float vA; varying float vR;
        void main(){ vec3 box = vec3(34.0, 22.0, 34.0);
          vec3 p = mod(position * box + uOff + vec3(sin(uTime * 0.9 + position.y * 40.0), 0.0, cos(uTime * 0.7 + position.x * 40.0)) * 0.5 - cameraPosition, box) - box * 0.5;
          vR = k.y; float d = length(p);
          p -= uVel * k.x * 0.022 + vec3(0.0, 0.03, 0.0) * k.x;
          vA = step(k.y, uAmount) * smoothstep(17.0, 9.0, d) * smoothstep(0.6, 2.0, d);
          vec4 mv = viewMatrix * vec4(p + cameraPosition, 1.0); gl_Position = projectionMatrix * mv; if (vA <= 0.0) gl_Position = vec4(2.0); }`,
      fragmentShader: `uniform vec3 uLight; uniform float uEmber, uTime; varying float vA, vR; void main(){ vec3 c = mix(uLight, vec3(6.0, 1.7, 0.3) * (0.6 + 0.4 * sin(uTime * 9.0 + vR * 90.0)), uEmber); gl_FragColor = vec4(c, vA * 0.62); }`,
    }));
    this.points = new THREE.LineSegments(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 31;
  }
  update(dt: number, camVel: THREE.Vector3) {
    const w = this.uniforms.uWind.value;
    const s = 1 + this.uniforms.uStorm.value * 7;
    this.off.x += w.x * s * dt;
    this.off.y += w.y * (1 + this.uniforms.uStorm.value * 1.5) * dt;
    this.off.z += w.z * s * dt;
    this.uniforms.uVel.value.set(w.x * s, w.y, w.z * s).sub(camVel);
    this.points.visible = this.uniforms.uAmount.value > 0.001;
  }
}
