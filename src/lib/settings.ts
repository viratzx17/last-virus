// Game settings — localStorage में save। कोई account नहीं।

export type Quality = "auto" | "high" | "medium" | "low";
export type Difficulty = "easy" | "medium" | "hard";
export type RobotsMode = "auto" | "on" | "off";
export type GunKind = "pistol" | "rifle" | "shotgun" | "sniper";

export interface Settings {
  sensitivity: number; // 0.5 - 2.0 (aim assist radius multiplier)
  sound: boolean;
  volume: number; // 0 - 1
  vibration: boolean;
  quality: Quality;
  showFps: boolean;
  showDebug: boolean; // पहचाने हिस्से हरे रंग में
  autoFire: boolean; // AUTO ON = aim पर खुद fire
  lastGun: GunKind; // आखिरी चुनी gun याद रहे
}

const KEY = "ar_tag_settings_v3";

export const DEFAULT_SETTINGS: Settings = {
  sensitivity: 1,
  sound: true,
  volume: 0.7,
  vibration: true,
  quality: "auto",
  showFps: true,
  showDebug: false,
  autoFire: true,
  lastGun: "rifle",
};

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const p = JSON.parse(raw) as Partial<Settings>;
    return {
      sensitivity: Math.min(2, Math.max(0.5, Number(p.sensitivity) || 1)),
      sound: p.sound !== false,
      volume: Math.min(1, Math.max(0, Number(p.volume ?? 0.7))),
      vibration: p.vibration !== false,
      quality: p.quality === "high" || p.quality === "medium" || p.quality === "low" ? p.quality : "auto",
      showFps: p.showFps !== false,
      showDebug: p.showDebug === true,
      autoFire: p.autoFire !== false,
      lastGun: p.lastGun === "pistol" || p.lastGun === "shotgun" || p.lastGun === "sniper" ? p.lastGun : "rifle",
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch { /* storage full — ignore */ }
}

// ---- best scores (single player, per difficulty) ----
export function bestKey(d: Difficulty): string {
  return `ar_tag_best_${d}`;
}

export function getBest(d: Difficulty): number {
  try {
    return Number(localStorage.getItem(bestKey(d)) || 0);
  } catch {
    return 0;
  }
}

export function setBest(d: Difficulty, v: number) {
  try {
    localStorage.setItem(bestKey(d), String(v));
  } catch { /* ignore */ }
}

// ---- safety acknowledgement ----
const SAFETY_KEY = "ar_tag_safety_ack_v1";
export function safetyAcked(): boolean {
  try {
    return localStorage.getItem(SAFETY_KEY) === "1";
  } catch {
    return false;
  }
}
export function ackSafety() {
  try {
    localStorage.setItem(SAFETY_KEY, "1");
  } catch { /* ignore */ }
}

// ---- low-end device (4GB तक RAM या 4 तक CPU cores) ----
export function lowMode(): boolean {
  const q = loadSettings().quality;
  if (q !== "auto") return q === "low";
  const n = navigator as Navigator & { deviceMemory?: number };
  return (n.deviceMemory ?? 8) <= 4 || (n.hardwareConcurrency || 8) <= 4;
}
