import * as THREE from 'three';
import type { BiomeLook } from '../sim/biomes';
import { U } from './atmo';

const frag = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform vec3 uZenith, uHorizon, uGlow, uGround, uCloudColor, uSunDir, uSunColor;
uniform float uTime, uClouds, uStars, uAurora, uLava, uNight, uEnv;
uniform sampler2D uNoise;
float h13(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float cloudD(vec2 p){
  vec2 w = vec2(uTime * 0.0011, uTime * 0.0004);
  float n = texture2D(uNoise, p * 0.055 + w).r * 0.62 + texture2D(uNoise, p * 0.17 - w * 1.6).r * 0.27 + texture2D(uNoise, p * 0.61 + w * 2.0).g * 0.16;
  return n;
}
vec3 aurora(vec3 d){
  if (d.y < 0.04) return vec3(0.0);
  vec3 acc = vec3(0.0);
  float jitter = h13(floor(d * 900.0)) ;
  for (int i = 0; i < 26; i++) {
    float k = (float(i) + jitter) / 26.0;
    float alt = 1.0 + k * 0.95;
    vec2 p = d.xz / (d.y + 0.16) * alt;
    float sway = texture2D(uNoise, p * 0.018 + vec2(uTime * 0.0022, 0.0)).r;
    float line = abs(fract(p.x * 0.17 + p.y * 0.075 + sway * 1.9) - 0.5);
    float rays = 0.45 + 0.9 * texture2D(uNoise, vec2(p.x * 0.24 + p.y * 0.11 + uTime * 0.006, sway * 0.4)).g;
    float sheet = smoothstep(0.075, 0.0, line) * rays;
    vec3 c = mix(vec3(0.12, 1.0, 0.45), vec3(0.62, 0.18, 0.95), smoothstep(0.15, 1.0, k));
    acc += c * sheet * exp(-k * 2.4);
  }
  return acc * 0.13 * smoothstep(0.04, 0.3, d.y);
}
void main(){
  vec3 d = normalize(vDir);
  float y = max(d.y, 0.0);
  float sun = max(dot(d, uSunDir), 0.0);
  vec3 col = mix(uHorizon, uZenith, 1.0 - exp(-y * 3.4));
  // Haze brightens toward the sun, strongest along the horizon.
  col += uGlow * (0.55 * pow(sun, 5.0) * exp(-y * 3.0) + 0.35 * pow(sun, 24.0) + 0.9 * pow(sun, 260.0)) * mix(1.0, 0.3, uNight);
  if (uStars > 0.0 && d.y > 0.0) {
    vec3 q = d * 190.0;
    vec3 id = floor(q);
    float h = h13(id);
    float s = smoothstep(0.42, 0.0, length(fract(q) - 0.5)) * step(0.985, h);
    col += vec3(0.8, 0.9, 1.0) * s * (0.6 + 2.4 * fract(h * 777.0)) * uStars * smoothstep(0.0, 0.25, d.y) * (0.75 + 0.25 * sin(uTime * 2.0 + h * 400.0));
    float mw = texture2D(uNoise, d.xz * 0.3 + d.y).r * exp(-pow(dot(d, normalize(vec3(0.7, 0.35, -0.6))) * 3.6, 2.0));
    col += vec3(0.16, 0.18, 0.28) * mw * 0.5 * uStars;
  }
  float disc = smoothstep(0.99976, 0.99986, dot(d, uSunDir));
  float occl = 1.0;
  if (uClouds > 0.0 && d.y > 0.0) {
    vec2 p = d.xz / (d.y + 0.11) * 1.5;
    float n = cloudD(p);
    float lo = mix(0.70, 0.30, uClouds);
    float a = smoothstep(lo, lo + 0.22, n);
    float n2 = cloudD(p + uSunDir.xz * 0.28);
    float lit = clamp(0.62 + (n - n2) * 4.2, 0.18, 1.25);
    vec3 cc = uCloudColor * mix(uHorizon * 0.85 + 0.06, uSunColor * 0.26 + uHorizon * 0.35, lit);
    cc += uGlow * pow(sun, 9.0) * 0.7 * (1.0 - a * 0.6) * mix(1.0, 0.2, uNight);
    a *= smoothstep(0.0, 0.14, d.y);
    col = mix(col, cc, a * 0.94);
    occl = 1.0 - a;
  }
  if (uAurora > 0.0) col += aurora(d) * occl * uAurora;
  if (uNight > 0.5) {
    // Moon with a hint of maria.
    vec3 r = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0)));
    vec3 u = cross(r, uSunDir);
    vec2 m = vec2(dot(d, r), dot(d, u)) / 0.021;
    float md = smoothstep(1.0, 0.94, length(m)) * step(0.0, dot(d, uSunDir));
    col += vec3(0.95, 0.97, 1.0) * md * (0.75 + 0.7 * texture2D(uNoise, m * 0.11 + 0.3).r) * 1.6 * occl;
  } else col += uSunColor * disc * occl * mix(9.0, 1.5, uEnv);
  if (d.y < 0.0) {
    vec3 g = uGround * (uHorizon * 0.55 + uSunColor * 0.16 * max(uSunDir.y, 0.05));
    col = mix(col, g, smoothstep(0.0, 0.22, -d.y));
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export class Sky {
  mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private env: THREE.WebGLRenderTarget | null = null;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }',
      fragmentShader: frag,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTime: U.uTime, uNoise: U.uNoise, uSunDir: U.uSunDir, uSunColor: { value: new THREE.Color() },
        uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
        uGround: { value: new THREE.Color() }, uCloudColor: { value: new THREE.Color() },
        uClouds: { value: 0 }, uStars: { value: 0 }, uAurora: { value: 0 }, uLava: { value: 0 }, uNight: { value: 0 }, uEnv: { value: 0 },
      },
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10; // after opaque geometry: only shade visible sky
  }

  apply(look: BiomeLook) {
    const u = this.mat.uniforms;
    u.uZenith.value.set(look.zenith);
    u.uHorizon.value.set(look.horizon);
    u.uGlow.value.set(look.sunGlow);
    u.uGround.value.set(look.ground);
    u.uCloudColor.value.set(look.cloudColor);
    u.uSunColor.value.set(look.sunColor).multiplyScalar(look.sunPower);
    u.uClouds.value = look.clouds;
    u.uStars.value = look.stars;
    u.uAurora.value = look.aurora;
    u.uNight.value = look.stars > 0.5 ? 1 : 0;
    const el = (look.sunElev * Math.PI) / 180;
    const az = (look.sunAzim * Math.PI) / 180;
    // Azimuth 0 is straight down the hill.
    U.uSunDir.value.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    U.uSunColor.value.set(look.sunColor).multiplyScalar(look.sunPower);
    U.uFogColor.value.set(look.fogColor);
    U.uFogGlow.value.set(look.sunGlow);
    if (look.stars > 0.5) U.uFogGlow.value.multiplyScalar(0.25);
    U.uFogDensity.value = look.fogDensity;
    U.uWhiteColor.value.set(look.fogColor).lerp(new THREE.Color(1, 1, 1), 0.45);
  }

  /** Image-based light from the sky itself. */
  environment(renderer: THREE.WebGLRenderer): THREE.Texture {
    this.env?.dispose();
    const scene = new THREE.Scene();
    scene.add(this.mesh);
    this.mat.uniforms.uEnv.value = 1;
    const pm = new THREE.PMREMGenerator(renderer);
    this.env = pm.fromScene(scene, 0.015, 0.1, 10);
    pm.dispose();
    this.mat.uniforms.uEnv.value = 0;
    return this.env.texture;
  }
}
