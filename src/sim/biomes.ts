export type SectionType =
  | 'open' | 'glade' | 'gully' | 'park' | 'ridge' | 'chute' | 'rollers' | 'split' | 'pipe';
export type TreeKind = 'spruce' | 'birch' | 'dead';
export type PropKind = 'torii' | 'lamp' | 'lift' | 'arch' | 'lantern';
export type BiomeId = 'alpine' | 'hokkaido' | 'glacier' | 'redrock' | 'volcano' | 'aurora';

/** Rules the course generator follows. Must stay identical on every client. */
export interface BiomeGen {
  sections: Partial<Record<SectionType, number>>;
  grade: number; // multiplier on section steepness
  twist: number; // multiplier on heading changes
  treeDensity: number; // outside the run
  gladeDensity: number; // inside glades
  trees: Partial<Record<TreeKind, number>>;
  rockDensity: number;
  ice: number; // 0..1 share of natural ice
  roughness: number;
  drops: number; // chance of a cliff band after steep sections
  props: PropKind[];
  peakHeight: number; // backdrop mountains
  railStyle: 'steel' | 'log' | 'mixed';
}

/** Look only. Colours are linear-ish sRGB hex, converted by three. */
export interface BiomeLook {
  sunElev: number;
  sunAzim: number;
  sunColor: number;
  sunPower: number;
  zenith: number;
  horizon: number;
  sunGlow: number;
  ground: number;
  ambient: number;
  clouds: number;
  cloudColor: number;
  stars: number;
  aurora: number;
  fogColor: number;
  fogDensity: number;
  snowTint: number;
  rockA: number;
  rockB: number;
  strata: number;
  lava: number;
  ash: number;
  snowfall: number;
  embers: number;
  exposure: number;
  foliage: number;
  foliageSnow: number;
  bloom: number;
  saturation: number;
}
export interface Biome {
  id: BiomeId;
  name: string;
  blurb: string;
  gen: BiomeGen;
  look: BiomeLook;
}

export const BIOMES: Record<BiomeId, Biome> = {
  alpine: {
    id: 'alpine',
    name: 'Bluebird Alps',
    blurb: 'Groomed pistes, spruce forest and a full snow park under a clear sky.',
    gen: {
      sections: { open: 2, park: 3, gully: 1.5, rollers: 1.5, split: 2, chute: 1, ridge: 1, glade: 1, pipe: 1 },
      grade: 1, twist: 1, treeDensity: 0.5, gladeDensity: 0.1, trees: { spruce: 1 }, rockDensity: 0.12,
      ice: 0, roughness: 0.8, drops: 0.6, props: ['lift'], peakHeight: 1, railStyle: 'steel',
    },
    look: {
      sunElev: 33, sunAzim: -48, sunColor: 0xfff0dc, sunPower: 4.6, zenith: 0x1d55a8, horizon: 0x9cc4ea, sunGlow: 0xfff1d6,
      ground: 0xb9cbe0, ambient: 0.85, clouds: 0.38, cloudColor: 0xffffff, stars: 0, aurora: 0, fogColor: 0xa9c8e8,
      fogDensity: 0.00011, snowTint: 0xf4f8ff, rockA: 0x6a6765, rockB: 0x3c3a3b, strata: 0.15, lava: 0, ash: 0, snowfall: 0.05,
      embers: 0, exposure: 1.08, foliage: 0x2b4a30, foliageSnow: 0.55, bloom: 0.45, saturation: 1.08,
    },
  },
  hokkaido: {
    id: 'hokkaido',
    name: 'Hokkaido Powder',
    blurb: 'Deep powder, silver birch and torii gates in steady snowfall.',
    gen: {
      sections: { glade: 4, open: 1.5, gully: 2.5, rollers: 1.5, park: 1.5, split: 1.5, ridge: 0.5 },
      grade: 0.98, twist: 1.1, treeDensity: 0.6, gladeDensity: 0.16, trees: { birch: 3, spruce: 1 }, rockDensity: 0.03,
      ice: 0, roughness: 1.3, drops: 0.35, props: ['torii', 'lantern'], peakHeight: 0.6, railStyle: 'log',
    },
    look: {
      sunElev: 20, sunAzim: 35, sunColor: 0xffe2c4, sunPower: 1.9, zenith: 0x8397ab, horizon: 0xd2dce8, sunGlow: 0xfff0dc,
      ground: 0xc6ccd4, ambient: 1.25, clouds: 0.95, cloudColor: 0xdfe3e8, stars: 0, aurora: 0, fogColor: 0xccd8e6,
      fogDensity: 0.0011, snowTint: 0xf2f6ff, rockA: 0x5a5856, rockB: 0x353433, strata: 0, lava: 0, ash: 0, snowfall: 1,
      embers: 0, exposure: 1.16, foliage: 0x2f4336, foliageSnow: 0.8, bloom: 0.4, saturation: 0.95,
    },
  },
  glacier: {
    id: 'glacier',
    name: 'Blue Glacier',
    blurb: 'Fast ice, seracs and long ridge lines. Edges slip where it shines.',
    gen: {
      sections: { ridge: 3, chute: 2, rollers: 2, open: 2, gully: 2, split: 1, pipe: 1.5, park: 1 },
      grade: 1.08, twist: 0.9, treeDensity: 0, gladeDensity: 0, trees: {}, rockDensity: 0.22,
      ice: 0.45, roughness: 0.7, drops: 0.8, props: ['arch'], peakHeight: 1.25, railStyle: 'steel',
    },
    look: {
      sunElev: 24, sunAzim: 60, sunColor: 0xfff4e6, sunPower: 4.3, zenith: 0x144a92, horizon: 0xa8d2ec, sunGlow: 0xffffff,
      ground: 0xa6cbe2, ambient: 0.95, clouds: 0.22, cloudColor: 0xffffff, stars: 0, aurora: 0, fogColor: 0xaed4ec,
      fogDensity: 0.00016, snowTint: 0xecf6ff, rockA: 0x86c0dc, rockB: 0x2d6f99, strata: 0.35, lava: 0, ash: 0, snowfall: 0.12,
      embers: 0, exposure: 1.08, foliage: 0x2b4a30, foliageSnow: 0.6, bloom: 0.5, saturation: 1.08,
    },
  },
  redrock: {
    id: 'redrock',
    name: 'Red Rock Dusk',
    blurb: 'Sandstone canyons with a dusting of snow, big drops and low golden sun.',
    gen: {
      sections: { chute: 2.5, gully: 3, park: 2, split: 2, ridge: 1.5, rollers: 1.5, open: 1 },
      grade: 1.04, twist: 1.1, treeDensity: 0.08, gladeDensity: 0.04, trees: { spruce: 1, dead: 1 }, rockDensity: 0.25,
      ice: 0, roughness: 0.9, drops: 1, props: ['arch'], peakHeight: 0.8, railStyle: 'mixed',
    },
    look: {
      sunElev: 13, sunAzim: -28, sunColor: 0xffc490, sunPower: 4.6, zenith: 0x3b5c96, horizon: 0xf2b88c, sunGlow: 0xffa050,
      ground: 0xc79a86, ambient: 0.8, clouds: 0.45, cloudColor: 0xffc9a0, stars: 0, aurora: 0, fogColor: 0xe0a78a,
      fogDensity: 0.00022, snowTint: 0xfff6f0, rockA: 0xb4532c, rockB: 0x6e2a18, strata: 1, lava: 0, ash: 0, snowfall: 0,
      embers: 0, exposure: 1.16, foliage: 0x3c4a2a, foliageSnow: 0.35, bloom: 0.5, saturation: 1.1,
    },
  },
  volcano: {
    id: 'volcano',
    name: 'Ember Caldera',
    blurb: 'Snow over black basalt, glowing fissures and falling ash at sunset.',
    gen: {
      sections: { chute: 2, ridge: 2.5, gully: 2.5, rollers: 2, split: 1.5, open: 1, park: 1.5 },
      grade: 1.06, twist: 1, treeDensity: 0.07, gladeDensity: 0.05, trees: { dead: 1 }, rockDensity: 0.3,
      ice: 0.05, roughness: 1, drops: 0.9, props: [], peakHeight: 1.05, railStyle: 'mixed',
    },
    look: {
      sunElev: 9, sunAzim: 22, sunColor: 0xffd0ac, sunPower: 2.5, zenith: 0x33456e, horizon: 0x93706f, sunGlow: 0xd8683c,
      ground: 0x4a3434, ambient: 0.75, clouds: 0.75, cloudColor: 0x7a4a48, stars: 0.1, aurora: 0, fogColor: 0x62525c,
      fogDensity: 0.00030, snowTint: 0xdfe2ec, rockA: 0x2e2a2c, rockB: 0x141214, strata: 0.1, lava: 1, ash: 0.95, snowfall: 0.1,
      embers: 1, exposure: 1.10, foliage: 0x2a2422, foliageSnow: 0.2, bloom: 0.85, saturation: 1.05,
    },
  },
  aurora: {
    id: 'aurora',
    name: 'Aurora Night Park',
    blurb: 'Floodlit park laps beneath the northern lights.',
    gen: {
      sections: { park: 4, pipe: 2, open: 2, split: 2, glade: 1, rollers: 1.5, gully: 1 },
      grade: 0.98, twist: 0.9, treeDensity: 0.4, gladeDensity: 0.08, trees: { spruce: 1 }, rockDensity: 0.06,
      ice: 0.08, roughness: 0.7, drops: 0.4, props: ['lamp', 'lift'], peakHeight: 0.9, railStyle: 'steel',
    },
    look: {
      sunElev: 38, sunAzim: 30, sunColor: 0x9db8ff, sunPower: 0.95, zenith: 0x050a1c, horizon: 0x16304a, sunGlow: 0x8fa8e0,
      ground: 0x1a2a40, ambient: 1.1, clouds: 0.12, cloudColor: 0x2a3a58, stars: 1, aurora: 1, fogColor: 0x14283c,
      fogDensity: 0.0004, snowTint: 0xeaf2ff, rockA: 0x4a4d55, rockB: 0x24262c, strata: 0.1, lava: 0, ash: 0, snowfall: 0.25,
      embers: 0, exposure: 2.01, foliage: 0x1f3a2c, foliageSnow: 0.6, bloom: 0.9, saturation: 1.1,
    },
  },
};
export const BIOME_IDS = Object.keys(BIOMES) as BiomeId[];
