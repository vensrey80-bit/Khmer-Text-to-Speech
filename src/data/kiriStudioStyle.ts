export interface KiriOrbPalette {
  base: string;
  overlay: string;
}

export const KIRI_SOURCE_URL = "https://www.kiritts.com/";
export const KIRI_DASHBOARD_URL = "https://www.kiritts.com/dashboard";

/**
 * Color & surface tokens extracted from KiriTTS public stylesheets
 * (2e00uqtjn4tex.css / 1wgc3nl7_u_q7.css).
 */
export const KIRI_STUDIO_TOKENS = {
  light: {
    background: "#fafafa",
    foreground: "#292929",
    card: "#ffffff",
    workspace: "#f3f3f5",
    primary: "#0b0b0b",
    primaryForeground: "#fcfcfc",
    muted: "#e9e9ec",
    mutedForeground: "#787878",
    border: "#e4e4e7",
    radius: "1.5rem",
  },
  dark: {
    background: "#0f0f10",
    foreground: "#ffffff",
    card: "#19191a",
    workspace: "#0f0f10",
    primary: "#ffffff",
    primaryForeground: "#0f0f10",
    muted: "#2e2e2e",
    mutedForeground: "#a3a3a3",
    border: "rgba(255, 255, 255, 0.1)",
    radius: "1.5rem",
  },
} as const;

/**
 * Exact radial-gradient orb definitions extracted from KiriTTS's Generate Speech voice pills.
 */
export const KIRI_ORB_PALETTES: KiriOrbPalette[] = [
  {
    base: "#f4a462",
    overlay:
      "radial-gradient(circle at 33% 71%, #8c8fd8 0%, transparent 62%), radial-gradient(circle at 67% 29%, #3e596e 0%, transparent 48%), linear-gradient(176deg, #f4a462, #8c8fd8 140%)",
  },
  {
    base: "#ce8a88",
    overlay:
      "radial-gradient(circle at 26% 27%, #8c8fd8 0%, transparent 62%), radial-gradient(circle at 74% 73%, #573641 0%, transparent 48%), linear-gradient(14deg, #ce8a88, #8c8fd8 140%)",
  },
  {
    base: "#8c8fd8",
    overlay:
      "radial-gradient(circle at 71% 41%, #db9c5b 0%, transparent 62%), linear-gradient(228deg, #8c8fd8, #db9c5b 140%)",
  },
  {
    base: "#4d7eb3",
    overlay:
      "radial-gradient(circle at 50% 21%, #d7a19f 0%, transparent 62%), radial-gradient(circle at 50% 79%, #3e596e 0%, transparent 48%), linear-gradient(357deg, #4d7eb3, #d7a19f 140%)",
  },
  {
    base: "#ce8a88",
    overlay:
      "radial-gradient(circle at 37% 53%, #82acde 0%, transparent 62%), linear-gradient(80deg, #ce8a88, #82acde 140%)",
  },
  {
    base: "#cf614e",
    overlay:
      "radial-gradient(circle at 40% 64%, #869fc2 0%, transparent 62%), linear-gradient(167deg, #cf614e, #869fc2 140%)",
  },
];

const KIRI_NAMED_ORB_INDEX: Record<string, number> = {
  maly: 0,
  olivia: 1,
  emma: 2,
  james: 3,
  ethan: 4,
  sota: 5,
};

export function getKiriOrbPalette(voiceName: string): KiriOrbPalette {
  const key = voiceName.trim().toLowerCase();
  if (key in KIRI_NAMED_ORB_INDEX) {
    return KIRI_ORB_PALETTES[KIRI_NAMED_ORB_INDEX[key]];
  }
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return KIRI_ORB_PALETTES[hash % KIRI_ORB_PALETTES.length];
}

/**
 * 58-bar waveform height profile extracted verbatim from KiriTTS's Generate Speech player.
 */
export const KIRI_WAVEFORM_HEIGHTS: number[] = [
  47, 52, 45, 32, 22, 23, 33, 50, 66, 71, 60, 34, 43, 73, 89, 87, 68, 40, 30,
  46, 48, 39, 26, 25, 23, 37, 56, 71, 73, 58, 29, 49, 76, 89, 83, 62, 35, 33,
  45, 43, 33, 23, 27, 25, 42, 62, 75, 74, 55, 24, 54, 79, 88, 79, 57, 30, 34,
  42,
];

export const KIRI_DEFAULT_KM_TEXT =
  "សូមស្វាគមន៍មកកាន់ ApsaraVox Studio។ សូមរីករាយជាមួយសំឡេងខ្មែរ AI ដែលស្តាប់ទៅដូចធម្មជាតិ។ បច្ចេកវិទ្យារបស់យើងចាប់យកគ្រប់ភាពខុសប្លែកគ្នានៃការនិយាយរបស់មនុស្ស។";
