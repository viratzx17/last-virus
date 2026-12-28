import { useEffect, useRef, useState } from "react";
import {
  Crosshair, Camera, RotateCcw, Wifi, WifiOff, Heart, Zap, Users, Plus, LogIn,
  RefreshCw, Settings as SettingsIcon, HelpCircle, X, Copy, Share2, Check, ScanLine,
  Trophy, Skull, Activity, ChevronRight, Volume2, VolumeX, Target, Shield, Timer,
  Sparkles, Play, Pause, User, Globe, Bot, Vibrate, ArrowLeft, Info, Medal, Swords,
} from "lucide-react";
import { audio } from "./lib/audioEngine";
import {
  adaptProfileToLight, calibrateGarment, defaultProfile, detectColorInBox, findColorBlobs, guessColorName,
  lumaFromImageData, motionRatio, sampleCenter, segRatioInBox,
  type CalibratedColor, type ColorBlob, type GarmentKind, type GarmentProfile, type HSV,
} from "./lib/colorEngine";
import { poseEngine, handBoxFromArray, type DetectOut, type DetectTasks, type HitZones, type Roi, type SegResult, type ZoneBox } from "./lib/poseEngine";
import { GunScene, type GunQuality } from "./lib/gunScene";
import { TargetTracker, type PartialItem, type TrackedTarget } from "./lib/targets";
import { OrientationManager, type DisplayRot } from "./lib/orientation";
import { NetSession, randomCode, type MatchState, type Role } from "./lib/net";
import {
  loadSettings, saveSettings, getBest, setBest, safetyAcked, ackSafety,
  type Settings, type Difficulty, type RobotsMode, type GunKind,
} from "./lib/settings";

// ================= Constants =================
const HP_MAX = 200;
const RELOAD_MS = 2000;
const LOCK_MS = 300;
const ROUND_TIME_S = 90;
const WINS_NEEDED = 2;
const SWITCH_MS = 600;

// Original guns: Pistol 12/15 धीमी • Rifle 30/10 तेज़ • Shotgun 6/40 पास से भारी
const GUN_SPECS: Record<GunKind, { name: string; icon: string; mag: number; fireMs: number; base: number; recoilMul: number; shake: number }> = {
  pistol: { name: "Pistol", icon: "🔫", mag: 12, fireMs: 320, base: 15, recoilMul: 0.45, shake: 1.2 },
  rifle: { name: "Rifle", icon: "🎯", mag: 30, fireMs: 166, base: 10, recoilMul: 1.0, shake: 2.2 },
  shotgun: { name: "Shotgun", icon: "💥", mag: 6, fireMs: 900, base: 40, recoilMul: 2.3, shake: 6.5 },
};
const GUN_ORDER: GunKind[] = ["rifle", "pistol", "shotgun"];

type Screen = "menu" | "howto" | "settings" | "singleSetup" | "onlineSetup" | "permission" | "lobby" | "game" | "over";
type Mode = "single" | "online";
type Phase = "countdown" | "playing" | "roundEnd" | "finished";
type Zone = "head" | "chest" | "limb";

const DIFFS: Record<Difficulty, { label: string; hi: string; fireEvery: number; acc: number; dmg: number; killBonus: number }> = {
  easy: { label: "Easy", hi: "आराम से सीखो", fireEvery: 3.0, acc: 0.32, dmg: 6, killBonus: 100 },
  medium: { label: "Medium", hi: "असली चुनौती", fireEvery: 2.1, acc: 0.5, dmg: 8, killBonus: 150 },
  hard: { label: "Hard", hi: "सिर्फ़ pros के लिए", fireEvery: 1.4, acc: 0.65, dmg: 10, killBonus: 200 },
};

function gunDamage(gun: GunKind, z: Zone, t: TrackedTarget): number {
  let base = GUN_SPECS[gun].base;
  if (gun === "shotgun") {
    // पास = बड़ा दिखता target → apparent size से range falloff
    const h = t.z.full.yMax - t.z.full.yMin;
    base = h > 0.45 ? 40 : h > 0.25 ? 22 : 10;
  }
  if (z === "head") return base * 2; // headshot दोगुना
  if (z === "limb") return Math.round(base * 0.6);
  return base;
}

function opposite(c: "red" | "blue"): "red" | "blue" {
  return c === "red" ? "blue" : "red";
}

/** video-normalized → screen px (object-fit: cover mapping)। */
function videoToScreen(
  vx: number, vy: number, W: number, H: number, vw: number, vh: number
): { x: number; y: number } {
  const s = Math.max(W / Math.max(1, vw), H / Math.max(1, vh));
  const ox = (W - vw * s) / 2;
  const oy = (H - vh * s) / 2;
  return { x: ox + vx * vw * s, y: oy + vy * vh * s };
}

function cameraErrorHi(e: unknown): string {
  const n = e instanceof DOMException ? e.name : "";
  if (n === "NotAllowedError" || n === "SecurityError")
    return "Camera permission नहीं मिली — browser के 🔒/ⓘ आइकन से Camera Allow करो, फिर दोबारा दबाओ। iPhone: Settings → Safari → Camera → Allow।";
  if (n === "NotFoundError" || n === "OverconstrainedError")
    return "Back camera नहीं मिला — कोई और app camera इस्तेमाल कर रही हो तो बंद करो, या दूसरा browser try करो।";
  if (n === "NotReadableError")
    return "Camera busy है — WhatsApp/Meet जैसी app बंद करके दोबारा try करो।";
  if (n === "TypeError" && window.location.protocol !== "https:" && window.location.hostname !== "localhost")
    return "Camera के लिए HTTPS ज़रूरी है — https:// वाले link से खोलो।";
  return "Camera नहीं खुला — HTTPS + latest Chrome/Safari चाहिए। पेज reload करके दोबारा try करो।";
}

// ================= UI atoms =================
function Btn(props: {
  children: React.ReactNode; onClick?: () => void; color?: "green" | "red" | "blue" | "amber" | "ghost";
  disabled?: boolean; className?: string;
}) {
  const colors: Record<string, string> = {
    green: "bg-emerald-500/90 hover:bg-emerald-400 text-black shadow-[0_0_18px_rgba(34,255,136,0.45)]",
    red: "bg-rose-600/90 hover:bg-rose-500 text-white shadow-[0_0_18px_rgba(255,45,85,0.45)]",
    blue: "bg-blue-600/90 hover:bg-blue-500 text-white shadow-[0_0_18px_rgba(45,123,255,0.45)]",
    amber: "bg-amber-500/90 hover:bg-amber-400 text-black shadow-[0_0_18px_rgba(255,176,45,0.45)]",
    ghost: "bg-white/10 hover:bg-white/20 text-white border border-white/20",
  };
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className={`flex items-center justify-center gap-2 rounded-xl px-5 py-3.5 text-base font-bold active:scale-95 transition disabled:opacity-40 disabled:pointer-events-none ${colors[props.color ?? "green"]} ${props.className ?? ""}`}
    >
      {props.children}
    </button>
  );
}

function HpBar(props: { hp: number; max: number; color: "red" | "blue" | "green"; label: string; right?: boolean }) {
  const pct = Math.max(0, (props.hp / props.max) * 100);
  const bar = props.color === "red" ? "from-rose-500 to-red-400" : props.color === "blue" ? "from-blue-500 to-sky-400" : "from-emerald-500 to-lime-400";
  return (
    <div className={`flex-1 min-w-0 ${props.right ? "text-right" : ""}`}>
      <div className="flex items-center gap-1.5 mb-1 text-[11px] font-bold tracking-wide text-white/90">
        <Heart size={12} className={props.color === "red" ? "text-rose-400" : props.color === "blue" ? "text-sky-400" : "text-emerald-400"} />
        <span className="truncate">{props.label}</span>
        <span className="ml-auto font-mono">{Math.max(0, Math.round(props.hp))}</span>
      </div>
      <div className={`h-3 rounded-full bg-black/60 border border-white/20 overflow-hidden ${props.right ? "rotate-180" : ""}`}>
        <div className={`h-full rounded-full bg-gradient-to-r ${bar} transition-all duration-200`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Modal(props: { title: string; onClose?: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onClick={props.onClose}>
      <div
        className={`w-full ${props.wide ? "max-w-2xl" : "max-w-md"} max-h-[88vh] overflow-y-auto nice-scroll rounded-2xl border border-white/15 bg-[#0b0f1c] p-5 shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-extrabold">{props.title}</h2>
          {props.onClose && <button onClick={props.onClose} className="rounded-lg bg-white/10 p-2 hover:bg-white/20"><X size={16} /></button>}
        </div>
        {props.children}
      </div>
    </div>
  );
}

function Toggle(props: { on: boolean; onClick: () => void }) {
  return <button onClick={props.onClick} className={`toggle ${props.on ? "on" : ""}`} aria-label="toggle" />;
}

// overlay particle types
interface Spark { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; color: string; sprite: number }
interface EnemyShot { x1: number; y1: number; x2: number; y2: number; life: number; maxLife: number }

// गोल, soft spark sprites (एक बार canvas से — कोई plane किनारा नहीं, कोई alloc नहीं)
let sparkSprites: HTMLCanvasElement[] | null = null;
function getSparkSprites(): HTMLCanvasElement[] {
  if (sparkSprites) return sparkSprites;
  const mk = (inner: string, outer: string): HTMLCanvasElement => {
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 32;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(16, 16, 1, 16, 16, 15);
    grad.addColorStop(0, inner);
    grad.addColorStop(0.4, outer);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 32);
    return c;
  };
  sparkSprites = [
    mk("rgba(255,255,255,1)", "rgba(255,247,200,0.55)"),
    mk("rgba(255,242,170,1)", "rgba(255,165,55,0.55)"),
    mk("rgba(225,255,255,1)", "rgba(125,249,255,0.55)"),
    mk("rgba(220,215,205,1)", "rgba(160,150,135,0.55)"), // debris हल्का
    mk("rgba(120,110,100,1)", "rgba(70,65,60,0.55)"), // debris गहरा
  ];
  return sparkSprites;
}

// Bullet holes (world-anchored decals, pool 30, 20s fade) + dust puffs
interface Hole {
  x0: number; y0: number; // creation px (overlay coords)
  a0: number; b0: number; // gyro angles at creation
  fx0: number; fy0: number; // flow totals at creation
  born: number; size: number; rot: number; active: boolean;
}
interface Dust { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; size: number }

let holeSprite: HTMLCanvasElement | null = null;
function getHoleSprite(): HTMLCanvasElement {
  if (holeSprite) return holeSprite;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d")!;
  // गोल, soft edges — square बिल्कुल नहीं
  let grad = g.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, "rgba(8,6,6,0.98)");
  grad.addColorStop(0.45, "rgba(20,16,14,0.92)");
  grad.addColorStop(0.62, "rgba(90,80,70,0.5)"); // rim
  grad.addColorStop(0.8, "rgba(60,55,50,0.18)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  holeSprite = c;
  return c;
}

let dustSprite: HTMLCanvasElement | null = null;
function getDustSprite(): HTMLCanvasElement {
  if (dustSprite) return dustSprite;
  const c = document.createElement("canvas");
  c.width = 48;
  c.height = 48;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(24, 24, 2, 24, 24, 22);
  grad.addColorStop(0, "rgba(200,190,175,0.55)");
  grad.addColorStop(0.6, "rgba(170,160,150,0.28)");
  grad.addColorStop(1, "rgba(150,140,130,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 48, 48);
  dustSprite = c;
  return c;
}

function wrapDelta(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/** Sparse block-matching optical flow (80x45 luma) — global shift px। */
function computeFlow(prev: Uint8Array, curr: Uint8Array, w: number, h: number): { dx: number; dy: number } {
  const B = 8; // block
  const R = 5; // search radius
  let sx = 0, sy = 0, n = 0;
  for (let by = 6; by + B < h - 2; by += 12) {
    for (let bx = 4; bx + B < w - 2; bx += 14) {
      let best = Infinity, bdx = 0, bdy = 0;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const qx = bx + dx, qy = by + dy;
          if (qx < 0 || qy < 0 || qx + B > w || qy + B > h) continue;
          let sad = 0;
          for (let y = 0; y < B; y += 2) {
            for (let x = 0; x < B; x += 2) {
              const a = prev[(by + y) * w + bx + x];
              const c = curr[(qy + y) * w + qx + x];
              sad += a > c ? a - c : c - a;
            }
          }
          if (sad < best) { best = sad; bdx = dx; bdy = dy; }
        }
      }
      // सिर्फ़ भरोसेमंद blocks (बहुत ज़्यादा SAD = occlusion/textureless)
      if (best < 1200) { sx += bdx; sy += bdy; n++; }
    }
  }
  if (n === 0) return { dx: 0, dy: 0 };
  return { dx: sx / n, dy: sy / n };
}

// ================= Main App =================
export default function App() {
  // ---- navigation ----
  const [screen, setScreen] = useState<Screen>("menu");
  const [mode, setMode] = useState<Mode>("single");
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [showSafety, setShowSafety] = useState(() => !safetyAcked());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  // ---- single setup ----
  const [difficulty, setDifficulty] = useState<Difficulty>("medium");
  const [robotsMode, setRobotsMode] = useState<RobotsMode>("auto");

  // ---- online setup ----
  const [playerName, setPlayerName] = useState(() => {
    try { return localStorage.getItem("ar_tag_name") || ""; } catch { return ""; }
  });
  const [roomInput, setRoomInput] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [myColor, setMyColor] = useState<"red" | "blue">("red");
  const [isHost, setIsHost] = useState(false);
  const [oppName, setOppName] = useState("");
  const [oppColor, setOppColor] = useState<"red" | "blue">("blue");
  const [netStatus, setNetStatus] = useState<"idle" | "creating" | "joining" | "waiting" | "connected" | "reconnecting" | "failed">("idle");
  const [reconnectLeft, setReconnectLeft] = useState(0);
  const [rtt, setRtt] = useState(0);
  const [myReady, setMyReady] = useState(false);
  const [oppReady, setOppReady] = useState(false);

  // ---- permissions ----
  const [camGranted, setCamGranted] = useState(false);
  const [motionGranted, setMotionGranted] = useState(false);
  const [motionLive, setMotionLive] = useState("--");

  // ---- calibration (online) ----
  const [scanOpen, setScanOpen] = useState(false);
  const [calibration, setCalibration] = useState<CalibratedColor | null>(null);
  const [pantsCal, setPantsCal] = useState<GarmentProfile | null>(null);
  const [shoesCal, setShoesCal] = useState<GarmentProfile | null>(null);
  const [scanTarget, setScanTarget] = useState<GarmentKind>("shirt");
  const [scanning, setScanning] = useState(false);
  const [displayRot, setDisplayRot] = useState<DisplayRot>(0);
  const [landscapeLayout, setLandscapeLayout] = useState(false);
  const [scanPct, setScanPct] = useState(0);
  const [liveHint, setLiveHint] = useState("कैमरा opponent की पट्टी की ओर करें");
  const [liveRgb, setLiveRgb] = useState("rgb(80,80,80)");
  const [poseProgress, setPoseProgress] = useState(0);
  const [modelError, setModelError] = useState("");
  const [detectError, setDetectError] = useState(false);
  const [benchChip, setBenchChip] = useState("");

  // ---- game HUD ----
  const [phase, setPhase] = useState<Phase>("countdown");
  const [countdown, setCountdown] = useState(3);
  const [round, setRound] = useState(1);
  const [wh, setWh] = useState(0);
  const [wg, setWg] = useState(0);
  const [roundBanner, setRoundBanner] = useState<{ id: number; text: string }>({ id: 0, text: "" });
  const [myHP, setMyHP] = useState(HP_MAX);
  const [oppHP, setOppHP] = useState(HP_MAX);
  const [gunKind, setGunKind] = useState<GunKind>(settings.lastGun);
  const [ammo, setAmmo] = useState(GUN_SPECS[settings.lastGun].mag);
  const [reloading, setReloading] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockPct, setLockPct] = useState(0);
  const [lockZone, setLockZone] = useState<Zone | null>(null);
  const [detectLabel, setDetectLabel] = useState("Target खोज रहे हैं…");
  const [fps, setFps] = useState(0);
  const [score, setScore] = useState(0);
  const [kills, setKills] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [timeLeft, setTimeLeft] = useState(ROUND_TIME_S);
  const [paused, setPaused] = useState(false);
  const [dmgNums, setDmgNums] = useState<{ id: number; val: number; head: boolean; x: number; y: number }[]>([]);
  const [hitmark, setHitmark] = useState(0);
  const [flashRed, setFlashRed] = useState(0);
  const [banner, setBanner] = useState<{ id: number; text: string }>({ id: 0, text: "" });
  const [qualityToast, setQualityToast] = useState("");
  const [effQuality, setEffQuality] = useState<GunQuality>("high");
  const [over, setOver] = useState<{
    win: boolean; title: string; sub: string;
    score: number; acc: number; heads: number; kills: number; shots: number;
    best: number; newBest: boolean; rounds: string;
  } | null>(null);

  // ---- refs ----
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const permVideoRef = useRef<HTMLVideoElement | null>(null);
  const scanVideoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const threeRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const colorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const detectCanvasRef = useRef<HTMLCanvasElement | null>(null); // 320px pose frame
  const colorSmallRef = useRef<HTMLCanvasElement | null>(null); // 80px color sample
  const gunRef = useRef<GunScene | null>(null);
  const trackerRef = useRef<TargetTracker | null>(null);
  const netRef = useRef<NetSession | null>(null);
  if (!trackerRef.current) trackerRef.current = new TargetTracker();

  const screenRef = useRef<Screen>("menu");
  const modeRef = useRef<Mode>("single");
  const settingsRef = useRef<Settings>(settings);
  const phaseRef = useRef<Phase>("countdown");
  const pausedRef = useRef(false);
  const ammoRef = useRef(GUN_SPECS[settings.lastGun].mag);
  const gunKindRef = useRef<GunKind>(settings.lastGun);
  const magStateRef = useRef<Record<GunKind, number>>({ pistol: 12, rifle: 30, shotgun: 6 });
  const switchingUntilRef = useRef(0);
  const firingHeldRef = useRef(false);
  const reloadTokenRef = useRef(0);
  const [zoom, setZoom] = useState<1 | 2>(1);
  const zoomRef = useRef<1 | 2>(1);
  // holes + dust pools
  const holesRef = useRef<Hole[]>([]);
  const holeCursorRef = useRef(0);
  const dustRef = useRef<Dust[]>([]);
  const dustCursorRef = useRef(0);
  // world anchoring: gyro angles + optical flow totals + sign calibration
  const orientAnglesRef = useRef<{ alpha: number | null; beta: number | null }>({ alpha: null, beta: null });
  const flowTotalRef = useRef({ x: 0, y: 0 });
  const gyroCalRef = useRef({ sx: -1, sy: 1, fx: 0, fa: 0, fy: 0, fb: 0, n: 0, badX: 0, badY: 0, la: 0, lb: 0, has: false });
  const reloadingRef = useRef(false);
  const lockedRef = useRef(false);
  const lockStartRef = useRef(0);
  const lockTargetRef = useRef<number>(-1);
  const lockZoneRef = useRef<Zone | null>(null);
  const lastFireRef = useRef(0);
  const lastLockSoundRef = useRef(0);
  const gyroRef = useRef({ x: 0, y: 0, moving: false, lastMove: 0, mag: 0 });
  const calibrationRef = useRef<CalibratedColor | null>(null);
  const pantsCalRef = useRef<GarmentProfile | null>(null);
  const shoesCalRef = useRef<GarmentProfile | null>(null);
  const scanTargetRef = useRef<GarmentKind>("shirt");
  const oppColorRef = useRef<"red" | "blue">("blue");
  const myHPRef = useRef(HP_MAX);
  const oppHPRef = useRef(HP_MAX);
  const hostSimRef = useRef<MatchState>({ hh: HP_MAX, gh: HP_MAX, round: 1, wh: 0, wg: 0, phase: "countdown", countdownStart: 0, roundWinner: null, matchWinner: null, timerEnd: 0 });
  const linkUpRef = useRef(false);
  const isHostRef = useRef(false);
  const difficultyRef = useRef<Difficulty>("medium");
  const robotsModeRef = useRef<RobotsMode>("auto");
  const desiredRobotsRef = useRef(0);
  const countdownStartRef = useRef(0);
  const timerEndRef = useRef(0);
  const elapsedRef = useRef(0);
  const statsRef = useRef({ shots: 0, hits: 0, heads: 0, kills: 0, score: 0 });
  const lastBeepRef = useRef(-1);
  const qualityRef = useRef<GunQuality>("high");
  const detectMsRef = useRef(100);
  const shakeRef = useRef(0);
  const sparksRef = useRef<Spark[]>([]);
  const sparkCursorRef = useRef(0);
  const enemyShotsRef = useRef<EnemyShot[]>([]);
  const enemyCursorRef = useRef(0);
  const dmgDirRef = useRef<{ x: number; y: number; life: number } | null>(null);
  const strangersRef = useRef<HitZones[]>([]);
  const dimsRef = useRef({ W: 0, H: 0, vw: 1280, vh: 720 });
  const timersRef = useRef<number[]>([]);
  const dmgIdRef = useRef(0);
  const bannerIdRef = useRef(0);
  const roundIdRef = useRef(0);
  const samplesRef = useRef<HSV[]>([]);
  const pendingOnlineRef = useRef<{ action: "create" | "join"; code: string } | null>(null);
  const myReadyRef = useRef(false);
  const hostStartedRef = useRef(false);
  const finishedRef = useRef(false);
  const detectSeqRef = useRef(0);
  const detectFailRef = useRef(0);
  const netDirtyRef = useRef(false);
  const lastBcastRef = useRef(0);
  const benchDoneRef = useRef(false);
  const predScratch = useRef({ dx: 0, dy: 0 });
  const lastPctRef = useRef(-1);
  const sendSeqRef = useRef(0);
  const orientRef = useRef<OrientationManager | null>(null);
  // fusion + debug refs
  const handsRef = useRef<{ box: { xMin: number; yMin: number; xMax: number; yMax: number } }[]>([]);
  const segCacheRef = useRef<{ seg: SegResult; at: number } | null>(null);
  const garmentBlobsRef = useRef<ColorBlob[]>([]);
  const garmentNamesRef = useRef<string[]>([]);
  const roiDebugRef = useRef<{ roi: Roi; at: number } | null>(null);
  const pendingCropRef = useRef<Roi | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);
  const currLumaRef = useRef<Uint8Array | null>(null);
  const lumaInitRef = useRef(false);

  // ---- mirrors ----
  useEffect(() => { screenRef.current = screen; }, [screen]);
  useEffect(() => { modeRef.current = mode; }, [mode]);
  useEffect(() => {
    settingsRef.current = settings;
    saveSettings(settings);
    audio.setEnabled(settings.sound);
    audio.setVolume(settings.volume);
  }, [settings]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { pausedRef.current = paused; }, [paused]);
  useEffect(() => { ammoRef.current = ammo; }, [ammo]);
  useEffect(() => { gunKindRef.current = gunKind; }, [gunKind]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { calibrationRef.current = calibration; }, [calibration]);
  useEffect(() => { pantsCalRef.current = pantsCal; }, [pantsCal]);
  useEffect(() => { shoesCalRef.current = shoesCal; }, [shoesCal]);
  useEffect(() => { scanTargetRef.current = scanTarget; }, [scanTarget]);
  useEffect(() => { oppColorRef.current = oppColor; }, [oppColor]);
  useEffect(() => { isHostRef.current = isHost; }, [isHost]);
  useEffect(() => { difficultyRef.current = difficulty; }, [difficulty]);
  useEffect(() => { robotsModeRef.current = robotsMode; }, [robotsMode]);
  useEffect(() => { lockedRef.current = locked; }, [locked]);
  useEffect(() => { myReadyRef.current = myReady; }, [myReady]);

  function later(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      try { fn(); } catch { /* ignore */ }
    }, ms);
    timersRef.current.push(id);
  }
  function clearTimers() {
    timersRef.current.forEach((t) => clearTimeout(t));
    timersRef.current = [];
  }

  function buzz(p: number | number[]) {
    if (!settingsRef.current.vibration) return;
    try { if (navigator.vibrate) navigator.vibrate(p); } catch { /* ignore */ }
  }

  function showBanner(text: string) {
    const id = ++bannerIdRef.current;
    setBanner({ id, text });
    later(() => setBanner((b) => (b.id === id ? { id, text: "" } : b)), 1650);
  }

  function showRound(text: string) {
    const id = ++roundIdRef.current;
    setRoundBanner({ id, text });
    later(() => setRoundBanner((b) => (b.id === id ? { id, text: "" } : b)), 2300);
  }

  // share link ?room=
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("room");
      if (q && /^\d{4}$/.test(q)) {
        setRoomInput(q);
        setMode("online");
      }
    } catch { /* ignore */ }
    return () => {
      clearTimers();
      try { netRef.current?.destroy(); } catch { /* ignore */ }
      try { gunRef.current?.dispose(); } catch { /* ignore */ }
      streamRef.current?.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // apply audio settings on boot
  useEffect(() => {
    audio.setEnabled(settings.sound);
    audio.setVolume(settings.volume);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ================= Permissions =================
  function stopStream() {
    streamRef.current?.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
    streamRef.current = null;
    setCamGranted(false);
  }

  async function requestCamera() {
    audio.init();
    setError("");
    try {
      // 1280x720 (low-end पर 640x480)
      const q = benchDoneRef.current ? qualityRef.current : "medium";
      const idealW = q === "low" ? 640 : 1280;
      const idealH = q === "low" ? 480 : 720;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: idealW }, height: { ideal: idealH } },
        audio: false,
      });
      streamRef.current = stream;
      setCamGranted(true);
      later(() => attachVideos(), 60);
    } catch (e) {
      setError(cameraErrorHi(e));
    }
  }

  function attachVideos() {
    const s = streamRef.current;
    if (!s) return;
    for (const r of [permVideoRef, scanVideoRef, videoRef]) {
      if (r.current && r.current.srcObject !== s) {
        r.current.srcObject = s;
        r.current.play().catch(() => {});
      }
    }
    try { gunRef.current?.resize(); } catch { /* ignore */ }
  }

  useEffect(() => {
    if (streamRef.current) later(() => attachVideos(), 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, scanOpen]);

  async function requestMotion() {
    audio.init();
    setError("");
    try {
      const DME = window.DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
      if (DME && typeof DME.requestPermission === "function") {
        const res = await DME.requestPermission();
        if (res !== "granted") {
          setError("Motion permission नहीं मिली — iPhone में Settings → Safari → Motion & Orientation Access ON करो। बिना इसके भी खेल सकते हो।");
          return;
        }
      }
      const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      if (DOE && typeof DOE.requestPermission === "function") {
        try { await DOE.requestPermission(); } catch { /* ignore */ }
      }
      window.addEventListener("deviceorientation", (e) => {
        const x = (e.gamma ?? 0) / 45;
        const y = ((e.beta ?? 45) - 45) / 45;
        gyroRef.current.x = x;
        gyroRef.current.y = y;
        orientAnglesRef.current.alpha = e.alpha ?? null;
        orientAnglesRef.current.beta = e.beta ?? null;
        try { gunRef.current?.setGyro(x, y); } catch { /* ignore */ }
        setMotionLive(`γ ${Math.round(e.gamma ?? 0)}° β ${Math.round(e.beta ?? 0)}°`);
      });
      window.addEventListener("devicemotion", (e) => {
        const a = e.accelerationIncludingGravity;
        const rr = e.rotationRate;
        let mag = 0;
        if (a) {
          const m = Math.sqrt((a.x ?? 0) ** 2 + (a.y ?? 0) ** 2 + (a.z ?? 0) ** 2 - 9.8 ** 2);
          mag += Math.abs(m);
        }
        if (rr) mag += (Math.abs(rr.alpha ?? 0) + Math.abs(rr.beta ?? 0) + Math.abs(rr.gamma ?? 0)) / 120;
        const g = gyroRef.current;
        g.mag = g.mag * 0.85 + mag * 0.15;
        if (mag > 1.6) {
          g.moving = true;
          g.lastMove = performance.now();
        } else if (performance.now() - g.lastMove > 900) {
          g.moving = false;
        }
      });
      setMotionGranted(true);
    } catch {
      setError("Motion sensor उपलब्ध नहीं — gun sway बंद रहेगा, गेम फिर भी चलेगा।");
      setMotionGranted(true);
    }
  }

  // pose preload — app खुलते ही (loading पहले से), retry सहित। crash पर app बंद नहीं होगी।
  function initPose(force = false) {
    if (poseEngine.ready && !force) return;
    if (force) {
      try { poseEngine.destroy(); } catch { /* ignore */ }
    }
    setModelError("");
    poseEngine
      .init((p) => setPoseProgress(p))
      .then((m) => {
        if (m === "main") {
          setBenchChip((c) => (c ? `${c} • AI: main-thread` : "AI: main-thread (8/s)"));
          detectMsRef.current = 125;
        }
      })
      .catch(() => {
        setModelError("network/model issue");
        setPoseProgress(0);
      });
  }
  function retryDetection() {
    setDetectError(false);
    detectFailRef.current = 0;
    initPose(true);
  }
  useEffect(() => {
    initPose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // GPU benchmark → auto quality (एक बार, permission screen पर)
  function applyBenchQuality(q: GunQuality, fps: number) {
    qualityRef.current = q;
    setEffQuality(q);
    detectMsRef.current = q === "high" ? 84 : q === "medium" ? 100 : 125;
    audio.setReverbLight(q === "low");
    setBenchChip(fps > 0 ? `Auto quality: ${q} (${fps} FPS)` : `Auto quality: ${q}`);
  }
  useEffect(() => {
    if (screen !== "permission" || benchDoneRef.current) return;
    if (settingsRef.current.quality !== "auto") {
      const q = settingsRef.current.quality as GunQuality;
      benchDoneRef.current = true;
      applyBenchQuality(q, 0);
      setBenchChip(`Quality: ${q} (manual)`);
      return;
    }
    benchDoneRef.current = true;
    qualityRef.current = "medium"; // test पूरा होने तक safe default
    setEffQuality("medium");
    setBenchChip("GPU test चल रहा…");
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 270;
    c.style.cssText = "position:fixed;left:-9999px;top:0;width:480px;height:270px;";
    try { document.body.appendChild(c); } catch { /* ignore */ }
    let scene: GunScene | null = null;
    try {
      scene = new GunScene(c);
    } catch {
      try { document.body.removeChild(c); } catch { /* ignore */ }
      applyBenchQuality("low", 0);
      return;
    }
    let frames = 0;
    const t0 = performance.now();
    const step = () => {
      if (!scene) return;
      try { scene.update(1 / 60, false); } catch { /* ignore */ }
      frames++;
      if (frames < 70) {
        requestAnimationFrame(step);
      } else {
        const fps = (frames * 1000) / Math.max(1, performance.now() - t0);
        try { scene.dispose(); } catch { /* ignore */ }
        try { document.body.removeChild(c); } catch { /* ignore */ }
        applyBenchQuality(fps >= 50 ? "high" : fps >= 34 ? "medium" : "low", Math.round(fps));
      }
    };
    requestAnimationFrame(step);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // ================= Online: lobby + PeerJS =================
  function goPermission(m: Mode) {
    audio.init();
    audio.playClick();
    setError("");
    setMode(m);
    setScreen("permission");
  }

  function prepareCreate() {
    if (!playerName.trim()) { setError("पहले अपना नाम लिखो 🙂"); return; }
    try { localStorage.setItem("ar_tag_name", playerName.trim()); } catch { /* ignore */ }
    pendingOnlineRef.current = { action: "create", code: randomCode() };
    goPermission("online");
  }

  function prepareJoin() {
    if (!playerName.trim()) { setError("पहले अपना नाम लिखो 🙂"); return; }
    if (!/^\d{4}$/.test(roomInput.trim())) { setError("4 अंकों का room code डालो (जैसे 4821)"); return; }
    try { localStorage.setItem("ar_tag_name", playerName.trim()); } catch { /* ignore */ }
    pendingOnlineRef.current = { action: "join", code: roomInput.trim() };
    goPermission("online");
  }

  // lobby: connect + events
  useEffect(() => {
    if (screen !== "lobby") return;
    const pending = pendingOnlineRef.current;
    if (!pending) { setScreen("onlineSetup"); return; }
    const net = new NetSession();
    netRef.current = net;
    hostStartedRef.current = false;
    setMyReady(false);
    setOppReady(false);
    setOppName("");
    setNetStatus(pending.action === "create" ? "creating" : "joining");
    setError("");

    net.onEvent = (e) => {
      switch (e.type) {
        case "open":
          linkUpRef.current = true;
          setNetStatus("connected");
          break;
        case "opp":
          setOppName(e.name);
          setOppColor(e.color);
          if (!calibrationRef.current) {
            const def = defaultProfile(e.color);
            setCalibration(def);
          }
          break;
        case "oppReady":
          setOppReady(e.ready);
          break;
        case "state":
          onNetState(e.s);
          break;
        case "claim":
          onClaim(e.dmg, e.head);
          break;
        case "rematch":
          onRematchRequest();
          break;
        case "pong":
          setRtt(e.rtt);
          break;
        case "reconnecting":
          linkUpRef.current = false;
          setNetStatus("reconnecting");
          setReconnectLeft(e.left);
          break;
        case "reconnected":
          linkUpRef.current = true;
          setNetStatus("connected");
          showBanner("✅ Reconnected!");
          if (isHostRef.current) broadcastState();
          break;
        case "timeout":
          setNetStatus("failed");
          setError("Connection 15 second में वापस नहीं आया — दोनों फोन net check करके दोबारा join करो।");
          break;
        case "fatal":
          setNetStatus("failed");
          setError(e.message);
          break;
      }
    };

    (async () => {
      try {
        if (pending.action === "create") {
          // code busy हो तो नया बनाओ (5 कोशिश)
          let code = pending.code;
          for (let i = 0; i < 5; i++) {
            try {
              await net.create(code, playerName.trim(), myColor);
              break;
            } catch (err) {
              if (err instanceof Error && err.message === "TAKEN") {
                code = randomCode();
                if (i === 4) throw err;
                continue;
              }
              throw err;
            }
          }
          setRoomCode(code);
          setIsHost(true);
          setNetStatus("waiting");
        } else {
          setRoomCode(pending.code);
          await net.join(pending.code, playerName.trim(), myColor);
          setIsHost(false);
          // 'open' event से connected होगा
        }
      } catch (err) {
        const m = err instanceof Error ? err.message : "";
        setNetStatus("failed");
        if (m === "NOT_FOUND" || m === "JOIN_TIMEOUT" || m === "CONNECT_FAIL")
          setError("Room नहीं मिला — code सही है? Host ने पहले Create किया हो, online हो, और दोनों का internet चल रहा हो।");
        else if (m === "TAKEN")
          setError("Code busy है — दोबारा Create दबाओ।");
        else if (m === "PEER_TIMEOUT" || m === "PEER_INIT_FAIL")
          setError("Connection server से बात नहीं हो पाई — net check करके retry करो।");
        else setError("Connection में दिक्कत — दोबारा try करो।");
      }
    })();

    const pingIv = window.setInterval(() => {
      if (net.connected) net.ping();
    }, 3000);

    return () => {
      clearInterval(pingIv);
      // NOTE: यहाँ net destroy मत करो — lobby→game transition में भी cleanup चलता है।
      // Destroy सिर्फ leaveToMenu / unmount पर होता है।
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // host auto-start जब दोनों ready
  useEffect(() => {
    if (screen !== "lobby" || !isHost || !myReady || !oppReady || !oppName) return;
    if (hostStartedRef.current) return;
    hostStartedRef.current = true;
    later(() => {
      if (screenRef.current === "lobby") {
        startMatchHost();
        enterGame();
      }
    }, 900);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, isHost, myReady, oppReady, oppName]);

  function toggleReady() {
    if (netStatus !== "connected" && netStatus !== "waiting") return;
    if (!oppName) {
      setError("पहले opponent के join होने का इंतज़ार करो 🙂");
      later(() => setError(""), 2500);
      return;
    }
    audio.playClick();
    const v = !myReadyRef.current;
    setMyReady(v);
    netRef.current?.send({ t: "ready", ready: v });
  }

  function swapMyColor() {
    const c = opposite(myColor);
    setMyColor(c);
    netRef.current?.setMyColor(c);
    audio.playClick();
  }

  // ---- host authoritative match ----
  function broadcastState() {
    lastBcastRef.current = Date.now();
    netRef.current?.send({ t: "state", s: { ...hostSimRef.current } });
  }

  function startMatchHost() {
    hostSimRef.current = {
      hh: HP_MAX, gh: HP_MAX, round: 1, wh: 0, wg: 0,
      phase: "countdown", countdownStart: Date.now(),
      roundWinner: null, matchWinner: null, timerEnd: 0,
    };
    resetAmmoLocal();
    broadcastState();
  }

  function startRoundHost(round: number) {
    hostSimRef.current.hh = HP_MAX;
    hostSimRef.current.gh = HP_MAX;
    hostSimRef.current.round = round;
    hostSimRef.current.phase = "countdown";
    hostSimRef.current.countdownStart = Date.now();
    hostSimRef.current.roundWinner = null;
    hostSimRef.current.timerEnd = 0;
    resetAmmoLocal();
    broadcastState();
  }

  function endRoundHost(winner: Role | "tie") {
    const s = hostSimRef.current;
    if (s.phase !== "playing") return;
    s.phase = "roundEnd";
    if (winner === "tie") {
      s.roundWinner = null;
    } else {
      s.roundWinner = winner;
      if (winner === "host") s.wh += 1;
      else s.wg += 1;
    }
    broadcastState();
    // host local banners
    applyHostSimToHud();
    const iWon = winner === "host";
    if (winner === "tie") showRound("🤝 ROUND TIE — फिर से!");
    else {
      showRound(iWon ? "🎉 ROUND जीते!" : "😞 ROUND हारे");
      if (iWon) audio.playRoundStart(); else audio.playDefeat();
    }
    later(() => {
      if (screenRef.current !== "game" && screenRef.current !== "over") return;
      const cur = hostSimRef.current;
      if (cur.phase !== "roundEnd") return;
      if (cur.wh >= WINS_NEEDED || cur.wg >= WINS_NEEDED) {
        cur.phase = "finished";
        cur.matchWinner = cur.wh >= WINS_NEEDED ? "host" : "guest";
        broadcastState();
        applyHostSimToHud();
        finishOnline(cur.matchWinner === "host");
      } else if (winner === "tie") {
        startRoundHost(cur.round);
        showRound(`⚔️ ROUND ${cur.round}`);
        audio.playRoundStart();
      } else {
        const nr = cur.round + 1;
        startRoundHost(nr);
        showRound(`⚔️ ROUND ${nr}`);
        audio.playRoundStart();
      }
    }, 3200);
  }

  /** Host: guest के claim (guest ने मुझे मारा) लगाओ। */
  function onClaim(dmg: number, _head: boolean) {
    if (!isHostRef.current) return;
    const s = hostSimRef.current;
    if (s.phase !== "playing") return;
    const d = Math.min(20, Math.max(0, Math.round(dmg)));
    if (d <= 0) return;
    s.hh = Math.max(0, s.hh - d);
    broadcastState();
    applyHostSimToHud();
    if (s.hh <= 0) endRoundHost("guest");
  }

  /** Host: मेरा hit guest पर लगा। */
  function applyHostHit(dmg: number) {
    const s = hostSimRef.current;
    if (s.phase !== "playing") return;
    s.gh = Math.max(0, s.gh - dmg);
    broadcastState();
    applyHostSimToHud();
    if (s.gh <= 0) endRoundHost("host");
  }

  function applyHostSimToHud() {
    const s = hostSimRef.current;
    // host: my=hh, opp=gh
    if (myHPRef.current > s.hh) {
      setFlashRed((k) => k + 1);
      audio.playDamageTaken();
      buzz([80, 40, 80]);
      shakeRef.current = Math.min(16, shakeRef.current + 9);
    }
    myHPRef.current = s.hh;
    oppHPRef.current = s.gh;
    setMyHP(s.hh);
    setOppHP(s.gh);
    setRound(s.round);
    setWh(s.wh);
    setWg(s.wg);
    countdownStartRef.current = s.countdownStart;
    timerEndRef.current = s.timerEnd;
    if (phaseRef.current !== s.phase && (s.phase === "playing" || s.phase === "countdown" || s.phase === "roundEnd")) {
      setPhase(s.phase);
    }
  }

  // ---- guest: host state apply ----
  const lastRoundRef = useRef(1);
  const lastCountdownRef = useRef(0);
  function onNetState(s: MatchState) {
    if (isHostRef.current) return; // host अपना sim इस्तेमाल करता है
    hostSimRef.current = { ...s };
    countdownStartRef.current = s.countdownStart;
    timerEndRef.current = s.timerEnd;
    // guest: my=gh, opp=hh
    if (myHPRef.current > s.gh && screenRef.current === "game") {
      setFlashRed((k) => k + 1);
      audio.playDamageTaken();
      buzz([80, 40, 80]);
      shakeRef.current = Math.min(16, shakeRef.current + 9);
    }
    myHPRef.current = s.gh;
    oppHPRef.current = s.hh;
    setMyHP(s.gh);
    setOppHP(s.hh);
    setRound(s.round);
    setWh(s.wg); // guest view: my wins first? HUD shows YOU vs OPP — map below in render
    setWg(s.wh);
    if (s.round !== lastRoundRef.current) {
      lastRoundRef.current = s.round;
      lastCountdownRef.current = s.countdownStart;
      resetAmmoLocal();
      if (screenRef.current === "game") {
        showRound(`⚔️ ROUND ${s.round}`);
        audio.playRoundStart();
      }
    } else if (s.countdownStart !== lastCountdownRef.current && s.phase === "countdown") {
      // tie replay — same round, नया countdown
      lastCountdownRef.current = s.countdownStart;
      resetAmmoLocal();
      if (screenRef.current === "game") {
        showRound(`⚔️ ROUND ${s.round} — फिर से!`);
        audio.playRoundStart();
      }
    }
    if (s.phase === "roundEnd" && phaseRef.current === "playing" && screenRef.current === "game") {
      const iWon = s.roundWinner === "guest";
      if (!s.roundWinner) showRound("🤝 ROUND TIE — फिर से!");
      else {
        showRound(iWon ? "🎉 ROUND जीते!" : "😞 ROUND हारे");
        if (iWon) audio.playRoundStart(); else audio.playDefeat();
      }
    }
    setPhase(s.phase === "lobby" ? "countdown" : s.phase);
    if (s.phase === "finished" && screenRef.current === "game") {
      finishOnline(s.matchWinner === "guest");
    }
    // lobby/over में हो और match शुरू → game में जाओ (rematch auto-join)
    if (s.phase === "countdown" && (screenRef.current === "lobby" || screenRef.current === "over")) {
      setBusy("");
      lastRoundRef.current = s.round;
      lastCountdownRef.current = s.countdownStart;
      enterGame();
    }
  }

  function onRematchRequest() {
    // guest ने rematch माँगा → host auto-start (अगर match खत्म)
    if (isHostRef.current && hostSimRef.current.phase === "finished") {
      showBanner("🔄 Opponent rematch चाहता है — शुरू!");
      startMatchHost();
      lastRoundRef.current = 1;
      enterGame();
    }
  }

  function finishOnline(iWon: boolean) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const st = statsRef.current;
    const acc = st.shots ? Math.round((st.hits / st.shots) * 100) : 0;
    if (iWon) { audio.playVictory(); buzz([100, 60, 100, 60, 200]); }
    else { audio.playDefeat(); buzz([250, 100, 250]); }
    const s = hostSimRef.current;
    const myW = isHostRef.current ? s.wh : s.wg;
    const opW = isHostRef.current ? s.wg : s.wh;
    later(() => {
      setOver({
        win: iWon,
        title: iWon ? "VICTORY!" : "DEFEAT",
        sub: `Rounds ${myW} — ${opW} • ${oppName || "Opponent"} के खिलाफ`,
        score: st.score, acc, heads: st.heads, kills: st.kills, shots: st.shots,
        best: 0, newBest: false, rounds: `${myW} - ${opW}`,
      });
      setScreen("over");
    }, 1500);
  }

  function rematchOnline() {
    audio.playClick();
    if (isHostRef.current) {
      startMatchHost();
      lastRoundRef.current = 1;
      enterGame();
    } else {
      netRef.current?.send({ t: "rematch" });
      setBusy("Host rematch शुरू कर रहा है…");
      later(() => { if (screenRef.current === "over") setBusy(""); }, 6000);
      // host के state पर auto-enter (onNetState lobby? हम over पर हैं → handle:)
    }
  }

  // NOTE: guest rematch auto-join onNetState में handle होता है (over → countdown पर enterGame)।

  // ================= Enter game =================
  function resetAmmoLocal() {
    magStateRef.current = { pistol: 12, rifle: 30, shotgun: 6 };
    const full = GUN_SPECS[gunKindRef.current].mag;
    ammoRef.current = full;
    setAmmo(full);
    reloadingRef.current = false;
    setReloading(false);
  }

  /** Gun बदलो — animation + per-gun ammo याद रहे। */
  function switchGun(next?: GunKind) {
    const order = GUN_ORDER;
    const cur = gunKindRef.current;
    const to = next ?? order[(order.indexOf(cur) + 1) % order.length];
    if (to === cur || phaseRef.current !== "playing" || pausedRef.current) return;
    audio.playClick();
    magStateRef.current[cur] = ammoRef.current; // पुरानी gun की गोलियाँ save
    gunKindRef.current = to;
    setGunKind(to);
    setSettings((s) => ({ ...s, lastGun: to }));
    ammoRef.current = magStateRef.current[to];
    setAmmo(ammoRef.current);
    reloadingRef.current = false;
    setReloading(false);
    reloadTokenRef.current++; // पुराना reload cancel
    switchingUntilRef.current = performance.now() + SWITCH_MS;
    try {
      gunRef.current?.setGun(to);
      gunRef.current?.setRecoilMul(GUN_SPECS[to].recoilMul);
    } catch { /* ignore */ }
    showBanner(`${GUN_SPECS[to].icon} ${GUN_SPECS[to].name}!`);
  }

  function enterGame() {
    clearTimers();
    finishedRef.current = false;
    detectFailRef.current = 0;
    setDetectError(false);
    trackerRef.current?.reset();
    for (const s of sparksRef.current) s.life = 0; // pools reuse — array नहीं बदलो
    for (const s of enemyShotsRef.current) s.life = 0;
    strangersRef.current = [];
    handsRef.current = [];
    segCacheRef.current = null;
    garmentBlobsRef.current = [];
    roiDebugRef.current = null;
    pendingCropRef.current = null;
    lumaInitRef.current = false;
    sendSeqRef.current = 0;
    detectSeqRef.current = 0;
    for (const h of holesRef.current) h.active = false;
    for (const s of dustRef.current) s.life = 0;
    flowTotalRef.current.x = 0;
    flowTotalRef.current.y = 0;
    setZoom(1);
    dmgDirRef.current = null;
    lockTargetRef.current = -1;
    lockStartRef.current = 0;
    lockedRef.current = false;
    setLocked(false);
    setLockPct(0);
    setLockZone(null);
    setDmgNums([]);
    setBanner({ id: 0, text: "" });
    setElapsed(0);
    elapsedRef.current = 0;
    statsRef.current = { shots: 0, hits: 0, heads: 0, kills: 0, score: 0 };
    setScore(0);
    setKills(0);
    setPaused(false);
    pausedRef.current = false;
    lastBeepRef.current = -1;
    resetAmmoLocal();
    if (modeRef.current === "single") {
      myHPRef.current = HP_MAX;
      setMyHP(HP_MAX);
      setPhase("countdown");
      countdownStartRef.current = Date.now() + 400;
    } else {
      const s = hostSimRef.current;
      countdownStartRef.current = s.countdownStart || Date.now();
      timerEndRef.current = s.timerEnd;
      if (isHostRef.current) {
        myHPRef.current = s.hh;
        oppHPRef.current = s.gh;
        setMyHP(s.hh);
        setOppHP(s.gh);
        setRound(s.round);
        setWh(s.wh);
        setWg(s.wg);
      } else {
        myHPRef.current = s.gh;
        oppHPRef.current = s.hh;
        setMyHP(s.gh);
        setOppHP(s.hh);
        setRound(s.round);
        setWh(s.wg);
        setWg(s.wh);
      }
      setPhase(s.phase === "playing" ? "playing" : "countdown");
      if (s.round > 1 || s.phase === "countdown") showRound(`⚔️ ROUND ${s.round}`);
    }
    setScreen("game");
  }

  // ================= Fire / Reload =================
  function spawnDamageNum(val: number, head: boolean, x: number, y: number) {
    const id = ++dmgIdRef.current;
    // pool: ज़्यादा से ज़्यादा 6 damage texts
    setDmgNums((arr) => [...arr.slice(-5), { id, val, head, x, y }]);
    later(() => setDmgNums((arr) => arr.filter((d) => d.id !== id)), 850);
  }

  function screenPosOfZone(t: TrackedTarget, z: Zone): { x: number; y: number } {
    const d = dimsRef.current;
    const box = z === "head" ? t.z.head : t.z.chest;
    const nx = (box.xMin + box.xMax) / 2 + (Math.random() - 0.5) * 0.02;
    const ny = (box.yMin + box.yMax) / 2 + (Math.random() - 0.5) * 0.02;
    if (t.kind === "robot") return { x: nx * d.W, y: ny * d.H };
    return videoToScreen(nx, ny, d.W, d.H, d.vw, d.vh);
  }

  function burstSparks(x: number, y: number, head: boolean) {
    const pool = sparksRef.current;
    if (pool.length === 0) {
      for (let i = 0; i < 220; i++) pool.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 0.45, color: "#fff", sprite: 0 });
    }
    const d = dimsRef.current;
    const m = Math.min(d.W, d.H);
    const n = head ? 14 : 9;
    for (let i = 0; i < n; i++) {
      const c = sparkCursorRef.current;
      sparkCursorRef.current = c + 1 >= pool.length ? 0 : c + 1;
      const s = pool[c];
      const a = Math.random() * Math.PI * 2;
      const sp = (0.25 + Math.random() * 0.6) * m;
      s.x = x; s.y = y;
      s.vx = Math.cos(a) * sp;
      s.vy = Math.sin(a) * sp - m * 0.15;
      s.life = 0.45; s.maxLife = 0.45;
      s.color = head ? "#ffd23f" : "#fff";
      s.sprite = head ? 1 : (Math.random() < 0.5 ? 0 : 2);
    }
  }

  function fireEnemyShot(x1: number, y1: number, x2: number, y2: number) {
    const pool = enemyShotsRef.current;
    if (pool.length === 0) {
      for (let i = 0; i < 24; i++) pool.push({ x1: 0, y1: 0, x2: 0, y2: 0, life: 0, maxLife: 0.3 });
    }
    const c = enemyCursorRef.current;
    enemyCursorRef.current = c + 1 >= pool.length ? 0 : c + 1;
    const s = pool[c];
    s.x1 = x1; s.y1 = y1; s.x2 = x2; s.y2 = y2;
    s.life = 0.3; s.maxLife = 0.3;
  }

  /** Tukde (debris) — gray sparks, tez neeche girte। */
  function burstDebris(x: number, y: number, n: number) {
    const pool = sparksRef.current;
    if (pool.length === 0) {
      for (let i = 0; i < 220; i++) pool.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 0.45, color: "#fff", sprite: 0 });
    }
    const m = Math.min(dimsRef.current.W, dimsRef.current.H);
    for (let i = 0; i < n; i++) {
      const c = sparkCursorRef.current;
      sparkCursorRef.current = c + 1 >= pool.length ? 0 : c + 1;
      const s = pool[c];
      const a = Math.random() * Math.PI * 2;
      const sp = (0.2 + Math.random() * 0.5) * m;
      s.x = x; s.y = y;
      s.vx = Math.cos(a) * sp;
      s.vy = Math.sin(a) * sp - m * 0.05;
      s.life = 0.5; s.maxLife = 0.5;
      s.color = "#ccc";
      s.sprite = Math.random() < 0.5 ? 3 : 4;
    }
  }

  /** Dhool ka puff (pool 12)। */
  function puffDust(x: number, y: number, n: number) {
    const pool = dustRef.current;
    if (pool.length === 0) {
      for (let i = 0; i < 12; i++) pool.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1, size: 20 });
    }
    for (let i = 0; i < n; i++) {
      const c = dustCursorRef.current;
      dustCursorRef.current = c + 1 >= pool.length ? 0 : c + 1;
      const s = pool[c];
      s.x = x + (Math.random() - 0.5) * 24;
      s.y = y + (Math.random() - 0.5) * 16;
      s.vx = (Math.random() - 0.5) * 40;
      s.vy = -20 - Math.random() * 30;
      s.life = 1.0;
      s.maxLife = 1.0;
      s.size = 22 + Math.random() * 22;
    }
  }

  /** Gyro sign auto-calibration: optical flow से दिशा मिलाओ। */
  function calibrateGyroSign(flowDX: number, flowDY: number) {
    const ang = orientAnglesRef.current;
    const cal = gyroCalRef.current;
    if (ang.alpha === null || ang.beta === null) return;
    if (!cal.has) {
      cal.la = ang.alpha;
      cal.lb = ang.beta;
      cal.has = true;
      return;
    }
    const dA = wrapDelta(ang.alpha, cal.la);
    const dB = ang.beta - cal.lb;
    cal.la = ang.alpha;
    cal.lb = ang.beta;
    cal.fx += flowDX;
    cal.fa += dA;
    cal.fy += flowDY;
    cal.fb += dB;
    cal.n += 1;
    if (cal.n < 8) return;
    if (Math.abs(cal.fx) > 6 && Math.abs(cal.fa) > 2) {
      if ((cal.sx * cal.fa > 0) !== (cal.fx > 0)) cal.badX += 1;
      else cal.badX = 0;
      if (cal.badX >= 2) { cal.sx *= -1; cal.badX = 0; }
    }
    if (Math.abs(cal.fy) > 6 && Math.abs(cal.fb) > 2) {
      if ((cal.sy * cal.fb > 0) !== (cal.fy > 0)) cal.badY += 1;
      else cal.badY = 0;
      if (cal.badY >= 2) { cal.sy *= -1; cal.badY = 0; }
    }
    cal.fx = 0; cal.fa = 0; cal.fy = 0; cal.fb = 0; cal.n = 0;
  }

  /**
   * Miss → दीवार/चीज़ पर गोल hole + चिंगारी + धूल + टुकड़े।
   * Spread + recoil/heat के हिसाब से हर hole थोड़ी अलग जगह।
   */
  function spawnHole() {
    const d = dimsRef.current;
    const gk = gunKindRef.current;
    let heat = 0;
    try { heat = gunRef.current?.getHeat() ?? 0; } catch { /* ignore */ }
    const baseSpread = gk === "shotgun" ? 30 : gk === "rifle" ? 14 : 10;
    const spread = baseSpread + heat * 40 + (gyroRef.current.moving ? 12 : 0);
    const ox = (Math.random() + Math.random() - 1) * spread;
    const oy = (Math.random() + Math.random() - 1) * spread;
    const x = d.W / 2 + ox;
    const y = d.H / 2 + oy;
    const pool = holesRef.current;
    if (pool.length === 0) {
      for (let i = 0; i < 30; i++) {
        pool.push({ x0: 0, y0: 0, a0: 0, b0: 0, fx0: 0, fy0: 0, born: 0, size: 30, rot: 0, active: false });
      }
    }
    const c = holeCursorRef.current;
    holeCursorRef.current = c + 1 >= pool.length ? 0 : c + 1;
    const h = pool[c];
    const ang = orientAnglesRef.current;
    h.x0 = x; h.y0 = y;
    h.a0 = ang.alpha ?? 0;
    h.b0 = ang.beta ?? 0;
    h.fx0 = flowTotalRef.current.x;
    h.fy0 = flowTotalRef.current.y;
    h.born = performance.now();
    h.size = (gk === "shotgun" ? 40 : 26) + Math.random() * 14;
    h.rot = Math.random() * Math.PI * 2;
    h.active = true;
    // effects उसी जगह
    burstSparks(x, y, false);
    burstDebris(x, y, gk === "shotgun" ? 10 : 5);
    puffDust(x, y, qualityRef.current === "low" ? 2 : 5);
  }

  function startReload() {
    const mag = GUN_SPECS[gunKindRef.current].mag;
    if (reloadingRef.current || ammoRef.current >= mag || phaseRef.current !== "playing" || pausedRef.current) return;
    reloadingRef.current = true;
    setReloading(true);
    try { gunRef.current?.startReload(); } catch { /* ignore */ }
    audio.playReload();
    const g = gunKindRef.current;
    const tok = ++reloadTokenRef.current;
    later(() => {
      if (tok !== reloadTokenRef.current) return; // switch हो गया था
      magStateRef.current[g] = GUN_SPECS[g].mag;
      if (gunKindRef.current === g) {
        ammoRef.current = GUN_SPECS[g].mag;
        setAmmo(ammoRef.current);
      }
      reloadingRef.current = false;
      setReloading(false);
    }, RELOAD_MS);
  }

  /**
   * Trigger: effects+गोली हमेशा; damage सिर्फ़ locked target पर।
   * target null = हवा में fire (manual, बिना lock)।
   */
  function pullTrigger(target: TrackedTarget | null, zone: Zone) {
    if (ammoRef.current <= 0) {
      audio.playEmpty();
      startReload();
      return;
    }
    const gk = gunKindRef.current;
    const spec = GUN_SPECS[gk];
    ammoRef.current -= 1;
    magStateRef.current[gk] = ammoRef.current;
    setAmmo(ammoRef.current);
    try { gunRef.current?.fire(); } catch { /* ignore */ }
    audio.playShot(gk);
    shakeRef.current = Math.min(14, shakeRef.current + spec.shake); // per-gun kick
    const st = statsRef.current;
    st.shots += 1;
    if (!target) {
      spawnHole(); // lock नहीं — दीवार/चीज़ पर hole
      if (ammoRef.current <= 0) {
        later(() => { audio.playEmpty(); startReload(); }, 250);
      }
      return;
    }
    // locked shot भी heat/harkat में चूक सकता है (shotgun हमेशा लगता है)
    if (gk !== "shotgun") {
      let heat = 0;
      try { heat = gunRef.current?.getHeat() ?? 0; } catch { /* ignore */ }
      let missP = 0;
      if (heat > 0.4) missP += (heat - 0.4) * 0.35;
      if (gyroRef.current.mag > 1.8) missP += 0.12;
      if (Math.random() < missP) {
        spawnHole();
        if (ammoRef.current <= 0) {
          later(() => { audio.playEmpty(); startReload(); }, 250);
        }
        return;
      }
    }
    const dmg = gunDamage(gk, zone, target);
    const head = zone === "head";
    st.hits += 1;
    if (head) st.heads += 1;
    setHitmark((k) => k + 1);
    if (head) audio.playHeadshot(); else audio.playHit();
    const p = screenPosOfZone(target, zone);
    spawnDamageNum(dmg, head, p.x, p.y);
    burstSparks(p.x, p.y, head);

    if (modeRef.current === "single") {
      st.score += dmg + (head ? 15 : 0);
      setScore(st.score);
      const res = trackerRef.current!.damage(target.id, dmg, performance.now());
      if (res.killed) {
        st.kills += 1;
        setKills(st.kills);
        const bonus = DIFFS[difficultyRef.current].killBonus + (head ? 50 : 0);
        st.score += bonus;
        setScore(st.score);
        showBanner(`💀 ELIMINATED +${bonus}`);
        buzz(60);
      }
    } else {
      // online — hits भी score में गिनो
      st.score += dmg;
      setScore(st.score);
      if (!linkUpRef.current) return; // reconnect के दौरान damage नहीं
      if (isHostRef.current) applyHostHit(dmg);
      else netRef.current?.send({ t: "claim", dmg, head });
    }

    if (ammoRef.current <= 0) {
      later(() => {
        audio.playEmpty();
        startReload();
      }, 250);
    }
  }

  /** Fire बटन (दोनों modes) — lock हो तो damage, नहीं तो हवा में गोली। */
  function tryManualFire(now: number) {
    if (phaseRef.current !== "playing" || pausedRef.current) return;
    if (reloadingRef.current || now < switchingUntilRef.current) return;
    const gunMs = GUN_SPECS[gunKindRef.current].fireMs;
    if (now - lastFireRef.current < gunMs) return;
    if (ammoRef.current <= 0) {
      audio.playEmpty();
      startReload();
      return;
    }
    lastFireRef.current = now;
    let target: TrackedTarget | null = null;
    if (lockedRef.current && lockTargetRef.current >= 0) {
      const t = trackerRef.current!.getTarget(lockTargetRef.current);
      if (t && t.alive && t.visible && t.confirmed) target = t;
    }
    pullTrigger(target, lockZoneRef.current ?? "chest");
  }

  // single: player को चोट
  function damagePlayer(dmg: number, fromX: number, fromY: number) {
    if (phaseRef.current !== "playing" || pausedRef.current) return;
    const nhp = Math.max(0, myHPRef.current - dmg);
    myHPRef.current = nhp;
    setMyHP(nhp);
    setFlashRed((k) => k + 1);
    audio.playDamageTaken();
    buzz([90, 40, 90]);
    shakeRef.current = Math.min(16, shakeRef.current + 8);
    dmgDirRef.current = { x: fromX, y: fromY, life: 1.4 };
    if (nhp <= 0) {
      phaseRef.current = "finished";
      setPhase("finished");
      finishSingle();
    }
  }

  function finishSingle() {
    const st = statsRef.current;
    const d = difficultyRef.current;
    const acc = st.shots ? Math.round((st.hits / st.shots) * 100) : 0;
    const prevBest = getBest(d);
    const newBest = st.score > prevBest;
    if (newBest) setBest(d, st.score);
    audio.playDefeat();
    buzz([250, 100, 250]);
    later(() => {
      setOver({
        win: false,
        title: "खत्म!",
        sub: `${DIFFS[d].label} • ${Math.floor(elapsedRef.current / 60)}:${String(Math.floor(elapsedRef.current % 60)).padStart(2, "0")} survived`,
        score: st.score, acc, heads: st.heads, kills: st.kills, shots: st.shots,
        best: Math.max(prevBest, st.score), newBest, rounds: "",
      });
      // best save on quit too — save score even if quit? death only; quit keeps best via same fn
      setScreen("over");
    }, 1400);
  }

  function quitToMenuFromGame() {
    // single: save best on quit as well
    if (modeRef.current === "single") {
      const st = statsRef.current;
      const d = difficultyRef.current;
      if (st.score > getBest(d)) setBest(d, st.score);
    }
    leaveToMenu();
  }

  // ================= Leave =================
  function leaveToMenu() {
    clearTimers();
    try { netRef.current?.destroy(); } catch { /* ignore */ }
    netRef.current = null;
    linkUpRef.current = false;
    pendingOnlineRef.current = null;
    hostStartedRef.current = false;
    stopStream();
    phaseRef.current = "countdown";
    setRoomCode("");
    setRoomInput("");
    setOppName("");
    setMyReady(false);
    setOppReady(false);
    setNetStatus("idle");
    setCalibration(null);
    setPantsCal(null);
    setShoesCal(null);
    setScanTarget("shirt");
    setScanOpen(false);
    setBusy("");
    setError("");
    setScreen("menu");
  }


  function copyCode() {
    try {
      navigator.clipboard.writeText(roomCode).catch(() => {});
      showBanner("Code copy ✓");
    } catch { /* ignore */ }
  }

  async function shareRoom() {
    const url = `${window.location.origin}${window.location.pathname}?room=${roomCode}`;
    const text = `🎯 AR Laser Tag 1v1 — room join करो! Code: ${roomCode} ${url}`;
    try {
      if (navigator.share) await navigator.share({ title: "AR Laser Tag", text, url });
      else await navigator.clipboard.writeText(text);
      showBanner("Share किया ✓");
    } catch { /* dismissed */ }
  }

  // ================= Calibration sampler (lobby scan overlay) =================
  useEffect(() => {
    if (!scanOpen || screen !== "lobby") return;
    if (!colorCanvasRef.current) {
      const c = document.createElement("canvas");
      c.width = 160; c.height = 90;
      colorCanvasRef.current = c;
    }
    const iv = window.setInterval(() => {
      const v = scanVideoRef.current;
      const c = colorCanvasRef.current;
      if (!v || !c || v.readyState < 2 || v.videoWidth === 0) return;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!g) return;
      g.drawImage(v, 0, 0, 160, 90);
      let img;
      try { img = g.getImageData(0, 0, 160, 90); } catch { return; }
      const s = sampleCenter(img.data, 160, 90, 0.34, 0.4);
      setLiveRgb(`rgb(${s.rgb.r},${s.rgb.g},${s.rgb.b})`);
      setLiveHint(`${guessColorName(s.hsv.h, s.hsv.s)} • H ${Math.round(s.hsv.h)}° S ${Math.round(s.hsv.s * 100)}%`);
      if (scanning) {
        samplesRef.current.push(s.hsv);
        setScanPct(Math.min(100, Math.round((samplesRef.current.length / 24) * 100)));
        if (samplesRef.current.length >= 24) {
          // multi-view: scan के दौरान सामने/पीछे/बगल घुमाओ → 3 hue centers
          const g = calibrateGarment(scanTargetRef.current, samplesRef.current);
          if (g) {
            if (scanTargetRef.current === "shirt") setCalibration(g);
            else if (scanTargetRef.current === "pants") setPantsCal(g);
            else setShoesCal(g);
            audio.playLock();
            buzz(60);
          } else {
            audio.playEmpty();
          }
          setScanning(false);
        }
      }
    }, 70);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanOpen, screen, scanning]);

  function startScan() {
    audio.init();
    samplesRef.current = [];
    setScanPct(0);
    setScanning(true);
  }

  // ================= GAME LOOPS =================
  useEffect(() => {
    if (screen !== "game") return;
    let raf = 0;
    let detectTimer = 0;
    let lastFrame = performance.now();
    let frames = 0;
    let fpsWinStart = performance.now();
    let fpsSum = 0;
    let fpsN = 0;
    let hudTick = 0;
    let lowSince = 0;

    if (!colorCanvasRef.current) {
      const c = document.createElement("canvas");
      c.width = 160; c.height = 90;
      colorCanvasRef.current = c;
    }
    // gun init
    if (threeRef.current && !gunRef.current) {
      try {
        gunRef.current = new GunScene(threeRef.current, { lowSpec: qualityRef.current === "low" });
        gunRef.current.setQuality(qualityRef.current);
        gunRef.current.setGun(gunKindRef.current);
        gunRef.current.setRecoilMul(GUN_SPECS[gunKindRef.current].recoilMul);
      } catch { /* WebGL unavailable — HUD still works */ }
    }
    if (poseEngine.mode === "main") detectMsRef.current = 125; // main-thread fallback: 8/s
    // ---- orientation: resize + orientationchange + screen.orientation ----
    const orient = new OrientationManager();
    orientRef.current = orient;
    const applyLayout = () => {
      const st = orient.getState();
      setDisplayRot(st.rot);
      setLandscapeLayout(st.landscapeLayout);
      try {
        gunRef.current?.setDisplayMode(st.landscapeLayout ? "landscape" : "portrait");
        if (st.rot !== 0) gunRef.current?.resize(window.innerHeight, window.innerWidth);
        else gunRef.current?.resize();
      } catch { /* ignore */ }
    };
    const unsubOrient = orient.onChange(() => applyLayout());
    orient.start();
    const onResize = () => { applyLayout(); };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    try {
      const so = window.screen?.orientation;
      if (so && typeof so.addEventListener === "function") so.addEventListener("change", onResize);
    } catch { /* ignore */ }
    applyLayout();

    // host: transitions 4Hz; broadcast सिर्फ़ change पर + 1Hz heartbeat (battery/net friendly)
    const hostIv = window.setInterval(() => {
      if (modeRef.current !== "online" || !isHostRef.current) return;
      const s = hostSimRef.current;
      const now = Date.now();
      if (s.phase === "countdown" && now >= s.countdownStart + 3200) {
        s.phase = "playing";
        s.timerEnd = now + ROUND_TIME_S * 1000;
        showRound("🔥 FIRE!");
        audio.playRoundStart();
        netDirtyRef.current = true;
      } else if (s.phase === "playing" && s.timerEnd && now >= s.timerEnd) {
        if (s.hh === s.gh) endRoundHost("tie");
        else endRoundHost(s.hh > s.gh ? "host" : "guest");
      }
      if (screenRef.current === "game") {
        if (netDirtyRef.current || now - lastBcastRef.current > 1000) {
          netDirtyRef.current = false;
          broadcastState();
        }
        applyHostSimToHud();
      }
    }, 250);

    // ---- helpers inside loop ----
    const dims = dimsRef.current;

    // cover mapping — numbers only, कोई object allocation नहीं
    const coverScratch = { s: 1, ox: 0, oy: 0 };
    function coverUpdate() {
      const O = dims;
      const s = Math.max(O.W / Math.max(1, O.vw), O.H / Math.max(1, O.vh));
      coverScratch.s = s;
      coverScratch.ox = (O.W - O.vw * s) / 2;
      coverScratch.oy = (O.H - O.vh * s) / 2;
    }
    function vToSx(vx: number): number {
      const O = dims;
      return (coverScratch.ox + vx * O.vw * coverScratch.s) / Math.max(1, O.W);
    }
    function vToSy(vy: number): number {
      const O = dims;
      return (coverScratch.oy + vy * O.vh * coverScratch.s) / Math.max(1, O.H);
    }

    const zoneScratch = { zone: "chest" as Zone, inside: false };
    function zoneAt(t: TrackedTarget, dx: number, dy: number): { zone: Zone; inside: boolean } {
      // predicted boxes के against test — test point को उल्टा shift करो (same math, zero alloc)
      const px = 0.5 - dx, py = 0.5 - dy;
      const z = t.z;
      if (px >= z.head.xMin && px <= z.head.xMax && py >= z.head.yMin && py <= z.head.yMax) {
        zoneScratch.zone = "head"; zoneScratch.inside = true; return zoneScratch;
      }
      if (px >= z.chest.xMin && px <= z.chest.xMax && py >= z.chest.yMin && py <= z.chest.yMax) {
        zoneScratch.zone = "chest"; zoneScratch.inside = true; return zoneScratch;
      }
      const inLimb =
        (px >= z.armL.xMin && px <= z.armL.xMax && py >= z.armL.yMin && py <= z.armL.yMax) ||
        (px >= z.armR.xMin && px <= z.armR.xMax && py >= z.armR.yMin && py <= z.armR.yMax) ||
        (px >= z.legL.xMin && px <= z.legL.xMax && py >= z.legL.yMin && py <= z.legL.yMax) ||
        (px >= z.legR.xMin && px <= z.legR.xMax && py >= z.legR.yMin && py <= z.legR.yMax);
      if (inLimb) { zoneScratch.zone = "limb"; zoneScratch.inside = true; return zoneScratch; }
      if (px >= z.full.xMin && px <= z.full.xMax && py >= z.full.yMin && py <= z.full.yMax) {
        zoneScratch.zone = "chest"; zoneScratch.inside = true; return zoneScratch;
      }
      zoneScratch.zone = "chest"; zoneScratch.inside = false; return zoneScratch;
    }

    const nearScratch = { t: null as TrackedTarget | null, dist: 0 };
    function nearestPredicted(now: number): { t: TrackedTarget | null; dist: number } {
      const list = trackerRef.current!.list;
      const ps = predScratch.current;
      let best: TrackedTarget | null = null;
      let bestD = Infinity;
      let bestEff = Infinity;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (!t.visible || !t.alive || !t.confirmed) continue; // evidence rule
        trackerRef.current!.predictOffset(t, now, ps);
        const dx = (t.z.centerX + ps.dx - 0.5) * 1.4;
        const dy = t.z.centerY + ps.dy - 0.5;
        const d = dx * dx + dy * dy;
        const eff = d - t.confidence * 0.0012; // confidence tiebreak
        if (eff < bestEff) { bestEff = eff; bestD = d; best = t; }
      }
      nearScratch.t = best;
      nearScratch.dist = best ? Math.sqrt(Math.max(0, bestD)) : Infinity;
      return nearScratch;
    }

    function handleLock(aiming: boolean, target: TrackedTarget | null, zone: Zone, now: number) {
      const canPlay = phaseRef.current === "playing" && !pausedRef.current;
      if (!canPlay || !aiming || !target) {
        if (lockedRef.current) {
          lockedRef.current = false;
          setLocked(false);
          setLockZone(null);
        }
        lockStartRef.current = 0;
        lockTargetRef.current = -1;
        if (lastPctRef.current !== 0) { lastPctRef.current = 0; setLockPct(0); }
        return;
      }
      if (lockTargetRef.current !== target.id) {
        lockTargetRef.current = target.id;
        lockStartRef.current = now;
      }
      if (lockStartRef.current === 0) lockStartRef.current = now;
      const held = now - lockStartRef.current;
      const pct = Math.min(1, held / LOCK_MS);
      const pctI = Math.round(pct * 100);
      if (pctI !== lastPctRef.current) { lastPctRef.current = pctI; setLockPct(pctI); }
      if (lockZoneRef.current !== zone) { lockZoneRef.current = zone; setLockZone(zone); }
      if (held >= LOCK_MS) {
        if (!lockedRef.current) {
          lockedRef.current = true;
          setLocked(true);
          if (now - lastLockSoundRef.current > 400) {
            audio.playLock();
            lastLockSoundRef.current = now;
          }
        }
        // AUTO ON तभी खुद fire; OFF में सिर्फ़ Fire बटन
        if (!settingsRef.current.autoFire) {
          if (ammoRef.current <= 0 && !reloadingRef.current) {
            audio.playEmpty();
            startReload();
          }
          return;
        }
        const gunMs = GUN_SPECS[gunKindRef.current].fireMs;
        if (!reloadingRef.current && ammoRef.current > 0 && now - lastFireRef.current >= gunMs && now >= switchingUntilRef.current) {
          lastFireRef.current = now;
          pullTrigger(target, zone);
        } else if (ammoRef.current <= 0 && !reloadingRef.current) {
          audio.playEmpty();
          startReload();
        }
      } else if (lockedRef.current) {
        lockedRef.current = false;
        setLocked(false);
      }
    }

    // ---- DETECTION loop (8-12/s): 320px frame → Worker; busy हो तो frame drop ----
    if (!detectCanvasRef.current) {
      const c = document.createElement("canvas");
      c.width = 320; c.height = 180;
      detectCanvasRef.current = c;
    }
    if (!colorSmallRef.current) {
      const c = document.createElement("canvas");
      c.width = 80; c.height = 45;
      colorSmallRef.current = c;
    }
    const dCanvas = detectCanvasRef.current;
    const dCtx = dCanvas.getContext("2d", { willReadFrequently: true });
    const cSmall = colorSmallRef.current;
    const cCtx = cSmall.getContext("2d", { willReadFrequently: true });
    // detection result → FUSION (pose + hand + seg + color + motion + tracking)
    const onDetectResult = (res: DetectOut | null) => {
      const now = performance.now();
      if (!res) {
        detectFailRef.current += 1;
        if (detectFailRef.current >= 10) setDetectError(true);
        pendingCropRef.current = null;
        return;
      }
      detectFailRef.current = 0;
      const tracker = trackerRef.current!;
      const isCrop = !!res.roi;
      if (isCrop && res.roi) {
        pendingCropRef.current = null;
        roiDebugRef.current = { roi: res.roi, at: now };
      }
      detectSeqRef.current += 1;
      const dets = res.poses;

      // ---- hands → boxes ----
      const handBoxes: ZoneBox[] = [];
      for (const h of res.hands) {
        const b = handBoxFromArray(h);
        if (b) handBoxes.push(b);
      }
      handsRef.current = handBoxes.map((box) => ({ box }));

      // ---- seg cache (1.2s तक valid) ----
      if (res.seg) segCacheRef.current = { seg: res.seg, at: now };
      const segCache = segCacheRef.current && now - segCacheRef.current.at < 1200
        ? segCacheRef.current.seg : null;

      // ---- motion frame (full-frame पर ही; crop baseline बिगाड़ेगा) ----
      let imgSmall: ImageData | null = null;
      if (!isCrop && cCtx) {
        const v = videoRef.current;
        if (v && v.readyState >= 2 && v.videoWidth > 0) {
          cCtx.drawImage(v, 0, 0, 80, 45);
          try { imgSmall = cCtx.getImageData(0, 0, 80, 45); } catch { imgSmall = null; }
        }
      }
      if (imgSmall) {
        if (!currLumaRef.current) currLumaRef.current = new Uint8Array(80 * 45);
        lumaFromImageData(imgSmall.data, currLumaRef.current);
        if (!lumaInitRef.current) {
          if (!prevLumaRef.current) prevLumaRef.current = new Uint8Array(80 * 45);
          prevLumaRef.current.set(currLumaRef.current);
          lumaInitRef.current = true;
        } else if (prevLumaRef.current) {
          // optical flow: scene shift accumulate (holes anchoring + gyro calibration)
          const fl = computeFlow(prevLumaRef.current, currLumaRef.current, 80, 45);
          flowTotalRef.current.x += fl.dx;
          flowTotalRef.current.y += fl.dy;
          calibrateGyroSign(fl.dx, fl.dy);
        }
      }
      // frame brightness → color matching adapt
      let avgLuma = 120;
      if (imgSmall && currLumaRef.current) {
        let sum = 0;
        const arr = currLumaRef.current;
        for (let i = 0; i < arr.length; i += 4) sum += arr[i];
        avgLuma = sum / Math.ceil(arr.length / 4);
      }
      const motionIn = (box: ZoneBox): number =>
        imgSmall && lumaInitRef.current && prevLumaRef.current
          ? motionRatio(prevLumaRef.current, imgSmall.data, 80, 45, box, 26) : 0;
      const segIn = (box: ZoneBox): number =>
        segCache ? segRatioInBox(segCache.grid, segCache.cols, segCache.rows, box) : 0;
      if (imgSmall && prevLumaRef.current && currLumaRef.current) {
        const tmp = prevLumaRef.current;
        prevLumaRef.current = currLumaRef.current;
        currLumaRef.current = tmp;
      }

      // confidence fusion helper: pose + seg + color + motion
      const fuseConf = (t: TrackedTarget, segR: number, mo: number, poseNow: boolean, handNow: boolean): number => {
        let c = 0;
        if (poseNow || t.evPose) c += 0.3 + 0.2 * t.z.visibility;
        if (handNow || t.evHand) c += 0.2;
        c += Math.min(0.2, segR * 0.7);
        if (modeRef.current === "online") { if (t.colorOk) c += 0.25; }
        else c += 0.1;
        c += Math.min(0.1, mo * 0.4);
        if (t.partial) c *= 0.9;
        return Math.min(1, c);
      };

      if (modeRef.current === "single") {
        const matches = tracker.updateHumans(dets, now, 0.5);
        for (const mt of matches) {
          const t = tracker.getTarget(mt.id);
          if (!t) continue;
          t.evPose = true;
          t.evAt = now;
          t.confirmed = true;
          t.confidence += (fuseConf(t, segIn(t.z.full), motionIn(t.z.full), true, false) - t.confidence) * 0.5;
        }
        // partials: hands + seg blobs (pose overlap न हो)
        const poseBoxes = dets.map((d) => d.full);
        const items: PartialItem[] = [];
        for (const b of handBoxes) items.push({ box: b, kind: "hand", dom: 0 });
        if (segCache) {
          for (const bl of segCache.blobs) {
            if (bl.dom === 5) continue;
            items.push({ box: bl.box, kind: "seg", dom: bl.dom });
          }
        }
        const touched = tracker.updatePartials(items, now, poseBoxes);
        for (const t of touched) {
          const r = segIn(t.z.full);
          const mo = motionIn(t.z.full);
          t.evSeg = r > 0.1;
          t.evMotion = mo > 0.08;
          if (t.source === "hand" || (t.source === "mixed" && t.evHand)) {
            t.confirmed = true; // hand landmarks मज़बूत सबूत
          } else {
            t.confirmed = r > 0.22 || mo > 0.08;
          }
          t.confidence += (fuseConf(t, r, mo, false, t.evHand) - t.confidence) * 0.5;
          t.evAt = now;
        }
      } else {
        // ONLINE: garment colors (रोशनी के हिसाब से adjusted) + evidence rule
        const profiles: CalibratedColor[] = [];
        const names: string[] = [];
        profiles.push(adaptProfileToLight(calibrationRef.current ?? defaultProfile(oppColorRef.current), avgLuma));
        names.push("shirt");
        if (pantsCalRef.current) { profiles.push(adaptProfileToLight(pantsCalRef.current, avgLuma)); names.push("pants"); }
        if (shoesCalRef.current) { profiles.push(adaptProfileToLight(shoesCalRef.current, avgLuma)); names.push("shoes"); }
        const doColorPass = detectSeqRef.current % 3 === 0;
        if (doColorPass && imgSmall) {
          garmentBlobsRef.current = findColorBlobs(imgSmall.data, 80, 45, profiles, 3, 8);
          garmentNamesRef.current = names;
        }
        const blobOverlap = (box: ZoneBox): boolean => {
          const cx = (box.xMin + box.xMax) / 2;
          const cy = (box.yMin + box.yMax) / 2;
          for (const bl of garmentBlobsRef.current) {
            if (cx >= bl.box.xMin && cx <= bl.box.xMax && cy >= bl.box.yMin && cy <= bl.box.yMax) return true;
          }
          return false;
        };
        const matched: HitZones[] = [];
        const strangers: HitZones[] = [];
        const used = new Set<number>();
        for (const d of dets) {
          const m = tracker.matchFor(d, used);
          const needColor = !isCrop && (doColorPass || !m); // crop पर cached color (frame नहीं है)
          let ok: boolean;
          if (needColor) {
            ok = false;
            if (imgSmall) {
              for (const prof of profiles) {
                if (detectColorInBox(imgSmall.data, 80, 45, d.chest, prof, 3).found) { ok = true; break; }
                if (detectColorInBox(imgSmall.data, 80, 45, d.legL, prof, 3).found) { ok = true; break; }
                if (detectColorInBox(imgSmall.data, 80, 45, d.legR, prof, 3).found) { ok = true; break; }
              }
              if (!ok && blobOverlap(d.full)) ok = true;
            }
            if (m) { m.colorOk = ok; m.colorAt = now; }
          } else {
            ok = m ? m.colorOk : false;
          }
          if (ok) { matched.push(d); if (m) used.add(m.id); }
          else strangers.push(d);
        }
        strangersRef.current = strangers;
        const matches = tracker.updateHumans(matched, now, 0.55);
        const matchIds = new Set<number>();
        for (const x of matches) matchIds.add(x.id);
        // partials (छुपा enemy) — pose overlap न हो
        const poseBoxes = matched.map((d) => d.full);
        const items: PartialItem[] = [];
        for (const b of handBoxes) items.push({ box: b, kind: "hand", dom: 0 });
        if (segCache) {
          for (const bl of segCache.blobs) {
            if (bl.dom === 5) continue;
            items.push({ box: bl.box, kind: "seg", dom: bl.dom });
          }
        }
        tracker.updatePartials(items, now, poseBoxes);
        // evidence rule हर visible target पर
        for (const t of tracker.list) {
          if (t.kind !== "human" || !t.visible || !t.alive) continue;
          const isPoseNow = matchIds.has(t.id);
          if (isPoseNow) t.evPose = true;
          if (t.partial && (doColorPass || now - t.colorAt > 1500) && imgSmall) {
            let pok = false;
            for (const prof of profiles) {
              if (detectColorInBox(imgSmall.data, 80, 45, t.z.full, prof, 3).found) { pok = true; break; }
            }
            if (!pok && blobOverlap(t.z.full)) pok = true;
            t.colorOk = pok;
            t.colorAt = now;
          }
          const segR = segIn(t.z.full);
          const mo = motionIn(t.z.full);
          if (segR > 0.1) t.evSeg = true;
          if (mo > 0.08) t.evMotion = true;
          t.evColor = t.colorOk;
          t.confirmed = t.colorOk && (isPoseNow || t.evHand || segR > 0.1 || (mo > 0.08 && now - t.lastSeen < 1500));
          t.confidence += (fuseConf(t, segR, mo, isPoseNow, t.evHand) - t.confidence) * 0.5;
          t.evAt = now;
        }
      }
    };

    const detectTick = () => {
      detectTimer = window.setTimeout(detectTick, detectMsRef.current);
      if (pausedRef.current || document.hidden) return; // background में pause
      if (phaseRef.current === "finished") return;
      if (poseEngine.isBusy) {
        // stuck watchdog: 3s से जवाब नहीं → cancel करके fail गिनो
        if (performance.now() - poseEngine.busySince > 3000) {
          poseEngine.cancelStuck();
          detectFailRef.current += 1;
          if (detectFailRef.current >= 10) setDetectError(true);
        }
        return; // पिछला बाकी → drop
      }
      if (!poseEngine.ready) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0 || !dCtx) return;
      dims.vw = video.videoWidth;
      dims.vh = video.videoHeight;
      const ts = performance.now();
      sendSeqRef.current += 1;
      const seq = sendSeqRef.current;
      const lowQ = qualityRef.current === "low";
      // rotation: pose हर बार; hand/seg बारी-बारी (low-end पर seg और कम)
      const tasks: DetectTasks = {
        pose: true,
        hand: poseEngine.hasHand && seq % 3 === 1,
        seg: poseEngine.hasSeg && (lowQ ? seq % 6 === 5 : seq % 3 === 2),
      };
      // crop बारी-बारी: खोए enemy के आसपास (velocity drift सहित), नहीं तो
      // crosshair-zoom crop (दूर के enemy के लिए) — low पर कम बार
      let roi: Roi | null = null;
      const cropTurn = seq % (lowQ ? 6 : 3) === 0;
      if (poseEngine.mode === "worker" && !pendingCropRef.current && cropTurn) {
        const lost = trackerRef.current!.lostTargets(ts, 4000);
        if (lost.length > 0) {
          const t = lost[0];
          const age = Math.min(2, Math.max(0, (ts - t.lostAt) / 1000));
          const pcx = t.lastPX + t.vx * age;
          const pcy = t.lastPY + t.vy * age;
          const rw = 0.45, rh = 0.45;
          const rx = Math.min(0.55, Math.max(0, pcx - rw / 2));
          const ry = Math.min(0.55, Math.max(0, pcy - rh / 2));
          roi = { x: rx, y: ry, w: rw, h: rh };
        } else {
          roi = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }; // crosshair zoom
        }
        dCtx.drawImage(
          video,
          roi.x * video.videoWidth, roi.y * video.videoHeight,
          roi.w * video.videoWidth, roi.h * video.videoHeight,
          0, 0, 320, 180
        );
        pendingCropRef.current = roi;
      }
      if (!roi) dCtx.drawImage(video, 0, 0, 320, 180);
      if (poseEngine.mode === "worker") {
        const roiSend = roi;
        createImageBitmap(dCanvas).then(
          (bmp) => {
            const sent = poseEngine.requestDetect({ kind: "bitmap", bitmap: bmp, ts, tasks, roi: roiSend }, onDetectResult);
            if (!sent) {
              if (roiSend) pendingCropRef.current = null;
              try { bmp.close(); } catch { /* ignore */ }
            }
          },
          () => { if (roiSend) pendingCropRef.current = null; }
        );
      } else {
        if (roi) pendingCropRef.current = null; // main fallback: crop नहीं
        poseEngine.requestDetect({ kind: "canvas", canvas: dCanvas, ts }, onDetectResult);
      }
    };
    detectTimer = window.setTimeout(detectTick, 120);

    // ---- per-frame lock (prediction से smooth) + enemy fire ----
    let labelTick = 0;
    function lockFrame(now: number) {
      const near = nearestPredicted(now);
      const assistR = 0.15 * settingsRef.current.sensitivity;
      if (!near.t) {
        labelTick++;
        if (labelTick % 12 === 0) {
          if (modeRef.current === "single") {
            let any = false;
            const list = trackerRef.current!.list;
            for (let i = 0; i < list.length; i++) {
              if (list[i].visible && list[i].alive) { any = true; break; }
            }
            setDetectLabel(any ? "निशाना लगाओ — crosshair target पर लाओ" : "कोई target नहीं — कैमरा घुमाओ / robots आ रहे हैं");
          } else {
            const cal = calibrationRef.current ?? defaultProfile(oppColorRef.current);
            setDetectLabel(
              strangersRef.current.length
                ? `⛔ अजनबी — ${cal.name === "red" ? "लाल" : "नीली"} पट्टी वाला चाहिए`
                : "Opponent खोज रहे हैं…"
            );
          }
        }
        handleLock(false, null, "chest", now);
        try { gunRef.current?.setAim(0, 0); } catch { /* ignore */ }
        return;
      }
      const ps = predScratch.current;
      trackerRef.current!.predictOffset(near.t, now, ps);
      const zr = zoneAt(near.t, ps.dx, ps.dy);
      const aiming = zr.inside || near.dist < assistR;
      if (modeRef.current === "online" && !linkUpRef.current) {
        labelTick++;
        if (labelTick % 12 === 0) setDetectLabel("📡 Reconnect हो रहा — फायर रुका है");
        handleLock(false, null, "chest", now);
      } else {
        labelTick++;
        if (labelTick % 12 === 0) {
          if (modeRef.current === "single") {
            setDetectLabel(
              aiming
                ? zr.zone === "head" ? `🎯 HEAD — ${near.t!.name}` : `🎯 ${near.t!.name} — lock…`
                : "नज़दीकी target पर aim करो"
            );
          } else {
            setDetectLabel(
              aiming
                ? zr.zone === "head" ? "🎯 HEADSHOT ZONE — hold = fire!" : "🎯 Opponent रेंज में — lock…"
                : "Opponent दिखा — crosshair उस पर लाओ"
            );
          }
        }
        handleLock(aiming, near.t, zr.zone, now);
      }
      try {
        coverUpdate();
        let sx: number, sy: number;
        if (near.t.kind === "robot") { sx = near.t.z.centerX + ps.dx; sy = near.t.z.centerY + ps.dy; }
        else { sx = vToSx(near.t.z.centerX + ps.dx); sy = vToSy(near.t.z.centerY + ps.dy); }
        gunRef.current?.setAim((sx - 0.5) * 2, (sy - 0.5) * 2);
      } catch { /* ignore */ }
    }

    function enemyFireFrame(dt: number) {
      const dp = DIFFS[difficultyRef.current];
      coverUpdate();
      const O = dims;
      const list = trackerRef.current!.list;
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (!t.visible || !t.alive) continue;
        t.fireAcc += dt;
        if (t.fireAcc < dp.fireEvery) continue;
        t.fireAcc = 0;
        t.muzzleT = 0.3;
        audio.playEnemyFire();
        let fx: number, fy: number;
        if (t.kind === "robot") { fx = t.z.centerX * O.W; fy = t.z.centerY * O.H; }
        else { fx = vToSx(t.z.chestCX) * O.W; fy = vToSy(t.z.chestCY) * O.H; }
        fireEnemyShot(fx, fy, O.W / 2 + (Math.random() - 0.5) * 60, O.H / 2 + (Math.random() - 0.5) * 60);
        if (gyroRef.current.mag > 2.0) {
          showBanner("🌀 DODGED!");
          audio.playDodge();
        } else if (Math.random() < dp.acc) {
          damagePlayer(dp.dmg, fx / Math.max(1, O.W), fy / Math.max(1, O.H));
        }
      }
    }

    // ---- RENDER loop (60fps): gun + overlay + shake + timers + quality ----
    const renderLoop = () => {
      raf = requestAnimationFrame(renderLoop);
      const now = performance.now();
      const dt = Math.min(0.05, (now - lastFrame) / 1000);
      lastFrame = now;

      // single: robots + respawns (smooth 60fps)
      if (modeRef.current === "single" && !pausedRef.current && phaseRef.current !== "finished") {
        const tr = trackerRef.current!;
        const rm = robotsModeRef.current;
        let humansVisible = false;
        for (let i = 0; i < tr.list.length; i++) {
          const t = tr.list[i];
          if (t.kind === "human" && t.visible && t.alive) { humansVisible = true; break; }
        }
        desiredRobotsRef.current = rm === "on" ? 3 : rm === "auto" ? (humansVisible ? 0 : 2) : 0;
        tr.updateRobots(dt, desiredRobotsRef.current, now);
        tr.updateRespawns(now);
      }

      // enemy fire + lock हर frame (prediction से smooth)
      if (modeRef.current === "single" && phaseRef.current === "playing" && !pausedRef.current) {
        enemyFireFrame(dt);
      }
      if (!pausedRef.current && (phaseRef.current === "playing" || phaseRef.current === "countdown")) {
        lockFrame(now);
      }
      // Fire बटन दबाए रखो → लगातार गोली (दोनों modes)
      if (firingHeldRef.current) tryManualFire(now);
      // muzzle decay
      for (const t of trackerRef.current!.list) {
        if (t.muzzleT > 0) t.muzzleT = Math.max(0, t.muzzleT - dt);
      }

      try { gunRef.current?.update(dt, gyroRef.current.moving); } catch { /* ignore */ }

      // shake decay + apply
      const sh = shakeRef.current;
      if (sh > 0.05) {
        const sx = (Math.random() - 0.5) * sh;
        const sy = (Math.random() - 0.5) * sh;
        const sr = (Math.random() - 0.5) * sh * 0.12;
        if (stageRef.current) stageRef.current.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) rotate(${sr.toFixed(2)}deg)`;
        shakeRef.current = sh * Math.pow(0.002, dt);
      } else if (stageRef.current && stageRef.current.style.transform) {
        stageRef.current.style.transform = "";
        shakeRef.current = 0;
      }

      drawOverlay(dt);

      // elapsed (single)
      if (modeRef.current === "single" && phaseRef.current === "playing" && !pausedRef.current) {
        elapsedRef.current += dt;
      }

      // countdown numbers + beeps
      const cdEnd = countdownStartRef.current + 3200;
      const rem = cdEnd - Date.now();
      if (phaseRef.current === "countdown") {
        const n = rem > 2200 ? 3 : rem > 1200 ? 2 : rem > 200 ? 1 : 0;
        setCountdown(n);
        if (n !== lastBeepRef.current && n >= 0) {
          lastBeepRef.current = n;
          audio.playCountdown(n);
          if (n === 0 && modeRef.current === "single") {
            showRound("🔥 FIRE!");
            phaseRef.current = "playing";
            setPhase("playing");
          }
        }
      }

      // fps + auto quality
      frames++;
      fpsSum += 1 / Math.max(1e-3, dt);
      fpsN++;
      hudTick += dt;
      if (hudTick >= 0.25) {
        hudTick = 0;
        const avg = fpsSum / Math.max(1, fpsN);
        fpsSum = 0; fpsN = 0;
        setFps(Math.round(avg));
        if (modeRef.current === "single") setElapsed(Math.floor(elapsedRef.current));
        else {
          const tl = Math.max(0, Math.round((timerEndRef.current - Date.now()) / 1000));
          setTimeLeft(timerEndRef.current ? tl : ROUND_TIME_S);
        }
        // auto degrade — 24 FPS से नीचे तो quality घटाओ
        if (settingsRef.current.quality === "auto") {
          if (avg < 24) {
            if (!lowSince) lowSince = now;
            if (now - lowSince > 2500) {
              lowSince = now;
              if (qualityRef.current === "high") applyQuality("medium", true);
              else if (qualityRef.current === "medium") applyQuality("low", true);
            }
          } else {
            lowSince = 0;
            frames = 0;
            fpsWinStart = now;
          }
        }
      }
      void frames; void fpsWinStart;
    };

    function applyQuality(q: GunQuality, auto: boolean) {
      qualityRef.current = q;
      setEffQuality(q);
      try { gunRef.current?.setQuality(q); } catch { /* ignore */ }
      audio.setReverbLight(q === "low");
      // main-thread fallback हमेशा 8/s (spec) — worker पर quality-wise 12/10/8
      detectMsRef.current = poseEngine.mode === "main" ? 125 : q === "high" ? 84 : q === "medium" ? 100 : 125;
      if (auto) {
        setQualityToast("📉 धीमे phone पर graphics auto-कम किए (smooth 30+ FPS के लिए)");
        later(() => setQualityToast(""), 3500);
      }
    }
    // manual quality from settings
    if (settingsRef.current.quality !== "auto") {
      applyQuality(settingsRef.current.quality as GunQuality, false);
    }

    raf = requestAnimationFrame(renderLoop);

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(detectTimer);
      clearInterval(hostIv);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      try {
        const so = window.screen?.orientation;
        if (so && typeof so.removeEventListener === "function") so.removeEventListener("change", onResize);
      } catch { /* ignore */ }
      try { unsubOrient(); } catch { /* ignore */ }
      try { orient.stop(); } catch { /* ignore */ }
      orientRef.current = null;
      setDisplayRot(0);
      setLandscapeLayout(false);
      try { gunRef.current?.dispose(); } catch { /* ignore */ }
      gunRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // ---- overlay drawing (called from render loop) ----
  function drawOverlay(dt: number) {
    const overlay = overlayRef.current;
    const video = videoRef.current;
    if (!overlay) return;
    const cw = overlay.clientWidth || window.innerWidth;
    const ch = overlay.clientHeight || window.innerHeight;
    if (overlay.width !== cw || overlay.height !== ch) { overlay.width = cw; overlay.height = ch; }
    const g = overlay.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, cw, ch);
    const d = dimsRef.current;
    d.W = cw; d.H = ch;
    if (video && video.videoWidth) { d.vw = video.videoWidth; d.vh = video.videoHeight; }

    // cover mapping — numbers only (per-frame allocation शून्य)
    const ocs = Math.max(cw / Math.max(1, d.vw), ch / Math.max(1, d.vh));
    const ocox = (cw - d.vw * ocs) / 2;
    const ocoy = (ch - d.vh * ocs) / 2;
    const MX = (vx: number): number => ocox + vx * d.vw * ocs;
    const MY = (vy: number): number => ocoy + vy * d.vh * ocs;
    const showDebug = settingsRef.current.showDebug;
    // गोल HP bar + नाम (box नहीं) — पुराने browsers के लिए fallback सहित
    const drawTargetTag = (x: number, y: number, w: number, label: string, hpFrac?: number) => {
      if (hpFrac !== undefined) {
        const bw = Math.min(150, Math.max(70, w * 0.8));
        const bx = x + w / 2 - bw / 2;
        const by = Math.max(20, y - 20);
        g.fillStyle = "rgba(0,0,0,0.65)";
        rrect(bx, by, bw, 8, 4);
        const col = hpFrac > 0.5 ? "#22ff88" : hpFrac > 0.25 ? "#ffb02d" : "#ff2d55";
        g.fillStyle = col;
        if (hpFrac > 0.02) rrect(bx + 1, by + 1, Math.max(2, (bw - 2) * Math.max(0, hpFrac)), 6, 3);
        g.fillStyle = "#fff";
        g.font = "bold 10px sans-serif";
        g.fillText(label, bx, by - 5);
      } else {
        g.fillStyle = "rgba(255,255,255,0.92)";
        g.font = "bold 12px sans-serif";
        g.fillText(label, x + 4, Math.max(12, y - 6));
      }
    };
    const rrect = (x: number, y: number, w: number, h: number, r: number) => {
      const gg = g as CanvasRenderingContext2D & { roundRect?: (x: number, y: number, w: number, h: number, r: number) => void };
      if (typeof gg.roundRect === "function") {
        g.beginPath();
        gg.roundRect(x, y, w, h, r);
        g.fill();
      } else {
        g.fillRect(x, y, w, h);
      }
    };

    const drawBracket = (x: number, y: number, w: number, h: number, color: string, label: string, hpFrac?: number) => {
      const L = Math.max(8, Math.min(26, w * 0.25, h * 0.25));
      g.strokeStyle = color;
      g.lineWidth = 3;
      g.shadowColor = color;
      g.shadowBlur = 8;
      g.beginPath();
      g.moveTo(x, y + L); g.lineTo(x, y); g.lineTo(x + L, y);
      g.moveTo(x + w - L, y); g.lineTo(x + w, y); g.lineTo(x + w, y + L);
      g.moveTo(x + w, y + h - L); g.lineTo(x + w, y + h); g.lineTo(x + w - L, y + h);
      g.moveTo(x + L, y + h); g.lineTo(x, y + h); g.lineTo(x, y + h - L);
      g.stroke();
      g.shadowBlur = 0;
      g.fillStyle = color;
      g.font = "bold 12px sans-serif";
      g.fillText(label, x + 4, Math.max(12, y - 6));
      if (hpFrac !== undefined) {
        const bw = Math.min(150, Math.max(70, w * 0.8));
        const bx = x + w / 2 - bw / 2;
        const by = Math.max(20, y - 22);
        g.fillStyle = "rgba(0,0,0,0.65)";
        g.fillRect(bx, by, bw, 10);
        const col = hpFrac > 0.5 ? "#22ff88" : hpFrac > 0.25 ? "#ffb02d" : "#ff2d55";
        g.fillStyle = col;
        g.fillRect(bx + 1, by + 1, (bw - 2) * Math.max(0, hpFrac), 8);
        g.fillStyle = "#fff";
        g.font = "bold 10px sans-serif";
        g.fillText(`${Math.ceil(hpFrac * HP_MAX)}`, bx + bw + 5, by + 9);
      }
    };

    // strangers (online, gray) — सिर्फ़ debug में (shooting में कोई box नहीं)
    if (modeRef.current === "online" && showDebug) {
      for (const z of strangersRef.current) {
        const ax = MX(z.full.xMin), ay = MY(z.full.yMin);
        const bx = MX(z.full.xMax), by = MY(z.full.yMax);
        g.setLineDash([6, 5]);
        g.strokeStyle = "rgba(160,160,170,0.8)";
        g.lineWidth = 2;
        g.strokeRect(ax, ay, bx - ax, by - ay);
        g.setLineDash([]);
        g.fillStyle = "rgba(200,200,210,0.9)";
        g.font = "bold 11px sans-serif";
        g.fillText("⛔ अजनबी — NO FIRE", ax + 4, ay - 6);
      }
    }

    // tracked targets
    for (const t of trackerRef.current!.list) {
      if (!t.alive || !t.visible) continue;
      const isLock = lockedRef.current && lockTargetRef.current === t.id;
      if (t.kind === "robot" && t.robot) {
        const r = t.robot;
        const bx = r.x * cw, by = r.y * ch;
        const R = r.r * Math.min(cw, ch);
        const col = isLock ? "#ff2d55" : `hsl(${r.hue} 90% 60%)`;
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.shadowColor = col;
        g.shadowBlur = 10;
        g.beginPath(); g.arc(bx, by, R, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.arc(bx, by - R * 1.5, R * 0.52, 0, Math.PI * 2); g.stroke();
        // antenna + eyes
        g.beginPath();
        g.moveTo(bx, by - R * 1.5 - R * 0.52);
        g.lineTo(bx, by - R * 1.5 - R * 0.9);
        g.stroke();
        g.fillStyle = col;
        g.beginPath(); g.arc(bx - R * 0.18, by - R * 1.5, R * 0.09, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(bx + R * 0.18, by - R * 1.5, R * 0.09, 0, Math.PI * 2); g.fill();
        g.shadowBlur = 0;
        // HP bar (smooth)
        t.dispHp += (t.hp - t.dispHp) * Math.min(1, dt * 10);
        if (Math.abs(t.hp - t.dispHp) < 0.5) t.dispHp = t.hp;
        const bw = 110;
        const byy = by - R * 1.5 - R - 26;
        g.fillStyle = "rgba(0,0,0,0.65)";
        rrect(bx - bw / 2, byy, bw, 10, 5);
        const hf = t.dispHp / t.maxHp;
        g.fillStyle = hf > 0.5 ? "#22ff88" : hf > 0.25 ? "#ffb02d" : "#ff2d55";
        if (hf > 0.02) rrect(bx - bw / 2 + 1, byy + 1, Math.max(2, (bw - 2) * hf), 8, 4);
        g.fillStyle = "#fff";
        g.font = "bold 11px sans-serif";
        g.fillText(`${r.name} ${Math.ceil(t.dispHp)}`, bx - bw / 2, byy - 4);
        // muzzle flash
        if (t.muzzleT > 0) {
          g.fillStyle = `rgba(255,200,80,${Math.min(1, t.muzzleT * 4)})`;
          g.beginPath(); g.arc(bx, by - R * 0.4, R * (0.5 + Math.random() * 0.4), 0, Math.PI * 2); g.fill();
        }
        // lock ring
        if (isLock) {
          g.strokeStyle = "#ff2d55";
          g.lineWidth = 2;
          g.setLineDash([8, 6]);
          g.beginPath(); g.arc(bx, by, R + 12 + Math.sin(performance.now() / 90) * 3, 0, Math.PI * 2); g.stroke();
          g.setLineDash([]);
        }
      } else {
        const ax = MX(t.z.full.xMin), ay = MY(t.z.full.yMin);
        const bx = MX(t.z.full.xMax), by = MY(t.z.full.yMax);
        const col = isLock ? "#ff2d55" : modeRef.current === "online" ? "#ffb02d" : "#22ff88";
        const showHp = modeRef.current === "single";
        // HP bar smooth घटे
        t.dispHp += (t.hp - t.dispHp) * Math.min(1, dt * 10);
        if (Math.abs(t.hp - t.dispHp) < 0.5) t.dispHp = t.hp;
        if (showDebug) {
          drawBracket(ax, ay, bx - ax, by - ay, col, `${t.name}`, showHp ? t.dispHp / t.maxHp : undefined);
        } else {
          // normal play: सिर्फ़ नाम + HP bar, कोई square/box नहीं
          drawTargetTag(ax, ay, bx - ax, `${t.name}`, showHp ? t.dispHp / t.maxHp : undefined);
        }
        // lock target → zone boxes (सिर्फ़ debug)
        if (isLock && showDebug) {
          const zones: { b: typeof t.z.head; c: string }[] = [
            { b: t.z.head, c: "#ffd23f" },
            { b: t.z.chest, c: "#33ccff" },
            { b: t.z.armL, c: "rgba(190,120,255,0.8)" },
            { b: t.z.armR, c: "rgba(190,120,255,0.8)" },
            { b: t.z.legL, c: "rgba(190,120,255,0.6)" },
            { b: t.z.legR, c: "rgba(190,120,255,0.6)" },
          ];
          for (const zn of zones) {
            const p1x = MX(zn.b.xMin), p1y = MY(zn.b.yMin);
            const p2x = MX(zn.b.xMax), p2y = MY(zn.b.yMax);
            g.strokeStyle = zn.c;
            g.lineWidth = 1.5;
            g.strokeRect(p1x, p1y, p2x - p1x, p2y - p1y);
          }
          // lock beam center → target
          const ccx = MX(t.z.centerX), ccy = MY(t.z.centerY);
          g.strokeStyle = "rgba(255,45,85,0.55)";
          g.lineWidth = 2;
          g.setLineDash([8, 6]);
          g.beginPath();
          g.moveTo(cw / 2, ch / 2);
          g.lineTo(ccx, ccy);
          g.stroke();
          g.setLineDash([]);
        }
        // enemy muzzle flash
        if (t.muzzleT > 0) {
          const mcx = MX(t.z.chestCX), mcy = MY(t.z.chestCY);
          g.fillStyle = `rgba(255,200,80,${Math.min(1, t.muzzleT * 4)})`;
          g.beginPath(); g.arc(mcx, mcy, 14 + Math.random() * 10, 0, Math.PI * 2); g.fill();
        }
      }
    }

    // ---- DEBUG MODE: पहचाना हिस्सा हरे रंग में ----
    if (settingsRef.current.showDebug) {
      const nowDbg = performance.now();
      // hands (green)
      for (const hb of handsRef.current) {
        const b = hb.box;
        g.strokeStyle = "#22ff88";
        g.lineWidth = 2;
        g.strokeRect(MX(b.xMin), MY(b.yMin), MX(b.xMax) - MX(b.xMin), MY(b.yMax) - MY(b.yMin));
        g.fillStyle = "#22ff88";
        g.font = "bold 10px sans-serif";
        g.fillText("HAND 👋", MX(b.xMin) + 2, MY(b.yMin) - 4);
      }
      // segmenter blobs (green dashed)
      const segDbg = segCacheRef.current && nowDbg - segCacheRef.current.at < 1500 ? segCacheRef.current.seg : null;
      if (segDbg) {
        const domNames = ["bg", "hair", "skin", "face", "clothes", "acc"];
        for (const bl of segDbg.blobs) {
          const b = bl.box;
          g.strokeStyle = "#22ff88";
          g.lineWidth = 1.5;
          g.setLineDash([4, 4]);
          g.strokeRect(MX(b.xMin), MY(b.yMin), MX(b.xMax) - MX(b.xMin), MY(b.yMax) - MY(b.yMin));
          g.setLineDash([]);
          g.fillStyle = "#22ff88";
          g.font = "bold 10px sans-serif";
          g.fillText(`SEG:${domNames[bl.dom] ?? "?"}`, MX(b.xMin) + 2, MY(b.yMax) + 12);
        }
      }
      // garment color blobs (per-garment color)
      const gCols = ["#ff9a3d", "#c084fc", "#f472b6"];
      const gNames = garmentNamesRef.current;
      for (const bl of garmentBlobsRef.current) {
        const b = bl.box;
        const col = gCols[bl.garment % gCols.length];
        g.strokeStyle = col;
        g.lineWidth = 2;
        g.strokeRect(MX(b.xMin), MY(b.yMin), MX(b.xMax) - MX(b.xMin), MY(b.yMax) - MY(b.yMin));
        g.fillStyle = col;
        g.font = "bold 10px sans-serif";
        g.fillText(`🎨${gNames[bl.garment] ?? "c"}`, MX(b.xMin) + 2, MY(b.yMin) - 4);
      }
      // crop/zoom search ROI (magenta)
      const rd = roiDebugRef.current;
      if (rd && nowDbg - rd.at < 1500) {
        const b = rd.roi;
        g.strokeStyle = "#ff4dff";
        g.lineWidth = 2;
        g.setLineDash([8, 5]);
        g.strokeRect(MX(b.x), MY(b.y), MX(b.x + b.w) - MX(b.x), MY(b.y + b.h) - MY(b.y));
        g.setLineDash([]);
        g.fillStyle = "#ff4dff";
        g.font = "bold 10px sans-serif";
        g.fillText("🔍 ZOOM", MX(b.x) + 4, MY(b.y) + 14);
      }
      // confirmed targets: green ✓ + evidence flags
      for (const t of trackerRef.current!.list) {
        if (t.kind !== "human" || !t.alive || !t.visible) continue;
        const fx = MX(t.z.full.xMin), fy = MY(t.z.full.yMin);
        const fw = MX(t.z.full.xMax) - fx, fh = MY(t.z.full.yMax) - fy;
        g.strokeStyle = t.confirmed ? "#22ff88" : "#ff2d55";
        g.lineWidth = 1.5;
        g.strokeRect(fx - 3, fy - 3, fw + 6, fh + 6);
        g.fillStyle = t.confirmed ? "#22ff88" : "#ff2d55";
        g.font = "bold 10px sans-serif";
        const f = (v: boolean) => (v ? "✓" : "-");
        g.fillText(
          `${t.confirmed ? "✓FIRE" : "✗HOLD"} ${Math.round(t.confidence * 100)}% P${f(t.evPose)}H${f(t.evHand)}S${f(t.evSeg)}M${f(t.evMotion)}C${f(t.evColor)}${t.partial ? " PART" : ""}`,
          fx - 3,
          fy + fh + 20
        );
      }
    }

    // ---- bullet holes (world-anchored, गोल soft, 20s fade) ----
    {
      const holes = holesRef.current;
      if (holes.length > 0) {
        const hspr = getHoleSprite();
        const ang = orientAnglesRef.current;
        const cal = gyroCalRef.current;
        const useGyro = ang.alpha !== null && ang.beta !== null;
        const ppx = cw / 55, ppy = ch / 55; // px per degree (approx FOV)
        for (let i = 0; i < holes.length; i++) {
          const h = holes[i];
          if (!h.active) continue;
          const age = (performance.now() - h.born) / 1000;
          if (age >= 20) { h.active = false; continue; }
          let dx = 0, dy = 0;
          if (useGyro) {
            dx = cal.sx * wrapDelta(ang.alpha as number, h.a0) * ppx;
            dy = cal.sy * ((ang.beta as number) - h.b0) * ppy;
          } else {
            dx = (flowTotalRef.current.x - h.fx0) * (cw / 80);
            dy = (flowTotalRef.current.y - h.fy0) * (ch / 45);
          }
          const x = h.x0 + dx, y = h.y0 + dy;
          if (x < -60 || y < -60 || x > cw + 60 || y > ch + 60) continue;
          const a = age < 15 ? 0.95 : 0.95 * (1 - (age - 15) / 5);
          g.globalAlpha = a;
          g.save();
          g.translate(x, y);
          g.rotate(h.rot);
          g.drawImage(hspr, -h.size / 2, -h.size / 2, h.size, h.size);
          g.restore();
          g.globalAlpha = 1;
        }
      }
    }
    // ---- dust puffs ----
    {
      const dust = dustRef.current;
      if (dust.length > 0) {
        const dspr = getDustSprite();
        for (let i = 0; i < dust.length; i++) {
          const s = dust[i];
          if (s.life <= 0) continue;
          s.life -= dt;
          if (s.life <= 0) continue;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          s.vx *= 1 - Math.min(1, dt * 2);
          const k = s.life / s.maxLife;
          const size = s.size * (1.4 - k * 0.4);
          g.globalAlpha = 0.6 * k;
          g.drawImage(dspr, s.x - size / 2, s.y - size / 2, size, size);
          g.globalAlpha = 1;
        }
      }
    }

    // sparks (hit feedback — खून नहीं) — गोल soft sprites, pool, कोई splice नहीं
    const sparks = sparksRef.current;
    const spr = getSparkSprites();
    const grav = Math.min(cw, ch) * 2.2;
    for (let i = 0; i < sparks.length; i++) {
      const s = sparks[i];
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) continue;
      s.vy += grav * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const k = s.life / s.maxLife;
      const size = 10 + k * 14;
      g.globalAlpha = k;
      g.drawImage(spr[s.sprite] ?? spr[0], s.x - size / 2, s.y - size / 2, size, size);
      g.globalAlpha = 1;
    }

    // enemy tracers — pool
    const shots = enemyShotsRef.current;
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) continue;
      const k = s.life / s.maxLife;
      g.strokeStyle = `rgba(255,80,80,${0.9 * k + 0.1})`;
      g.lineWidth = 3;
      g.shadowColor = "#ff2d55";
      g.shadowBlur = 10;
      g.beginPath();
      g.moveTo(s.x1, s.y1);
      g.lineTo(s.x1 + (s.x2 - s.x1) * (1 - k * 0.6), s.y1 + (s.y2 - s.y1) * (1 - k * 0.6));
      g.stroke();
      g.shadowBlur = 0;
    }

    // damage direction arrow
    const dd = dmgDirRef.current;
    if (dd && dd.life > 0) {
      dd.life -= dt;
      const ang = Math.atan2(dd.y - 0.5, dd.x - 0.5);
      const R = Math.min(cw, ch) * 0.36;
      const ax = cw / 2 + Math.cos(ang) * R;
      const ay = ch / 2 + Math.sin(ang) * R;
      g.save();
      g.translate(ax, ay);
      g.rotate(ang);
      g.fillStyle = `rgba(255,45,85,${Math.min(1, dd.life)})`;
      g.shadowColor = "#ff2d55";
      g.shadowBlur = 12;
      g.beginPath();
      g.moveTo(18, 0);
      g.lineTo(-8, -12);
      g.lineTo(-2, 0);
      g.lineTo(-8, 12);
      g.closePath();
      g.fill();
      g.restore();
    }
  }

  // auto-pause single when tab hidden
  useEffect(() => {
    const fn = () => {
      if (document.hidden && screenRef.current === "game" && modeRef.current === "single" && phaseRef.current === "playing") {
        setPaused(true);
      }
    };
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  }, []);

  // ================= RENDER =================
  const colorClash = oppName !== "" && myColor === oppColor;
  const myColorName = myColor === "red" ? "🔴 लाल" : "🔵 नीली";
  const oppColorName = oppColor === "red" ? "🔴 लाल" : "🔵 नीली";

  return (
    <div className="fixed inset-0 overflow-hidden bg-[#05070f] text-white">
      {/* safety first */}
      {showSafety && (
        <Modal title="⚠️ Safety First — ज़रूर पढ़ें">
          <div className="space-y-3 text-sm leading-relaxed text-white/85">
            <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3">
              <b>यह सिर्फ़ virtual laser-tag game है — असली हथियार जैसा कुछ नहीं।</b>
            </div>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>सिर्फ़ <b>सहमति (consent) वाले दोस्तों</b> के साथ खेलो जो खेल रहे हैं।</li>
              <li><b>खुली, सुरक्षित जगह</b> पर खेलो — पार्क, मैदान, बड़ा कमरा।</li>
              <li><b>सड़क, सीढ़ी, छत की मुंडेर</b> के पास बिल्कुल न खेलो — चलते समय ठोकर लग सकती है।</li>
              <li><b>अजनबी / राहगीरों</b> की ओर camera तानकर न खेलो — उनकी privacy का सम्मान करो।</li>
              <li>Camera video <b>सिर्फ़ तुम्हारे phone में</b> process होती है — कहीं upload/record नहीं होती। Online में सिर्फ़ HP/नाम जैसे छोटे messages जाते हैं।</li>
            </ul>
            <Btn color="green" className="w-full" onClick={() => { ackSafety(); setShowSafety(false); audio.init(); audio.playClick(); }}>
              <Shield size={18} /> समझ गया — Safe खेलूँगा
            </Btn>
          </div>
        </Modal>
      )}

      {/* ============ MAIN MENU ============ */}
      {screen === "menu" && (
        <div className="h-full overflow-y-auto nice-scroll bg-[radial-gradient(ellipse_at_top,#12233f_0%,#05070f_60%)]">
          <div className="mx-auto max-w-md px-5 py-8 pb-12">
            <div className="text-center mb-6">
              <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-cyan-600 shadow-[0_0_30px_rgba(34,255,136,0.5)]">
                <Crosshair size={34} className="text-black" />
              </div>
              <h1 className="text-3xl font-black tracking-tight">
                AR LASER TAG
              </h1>
              <p className="mt-1 text-sm text-white/60">असली दुनिया • Back Camera • बिना login • P2P Online</p>
            </div>
            {error && <div className="mb-4 rounded-xl border border-rose-500/50 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}
            <div className="space-y-2.5">
              <Btn color="green" className="w-full !py-4 !text-lg" onClick={() => { audio.init(); audio.playClick(); setError(""); setScreen("singleSetup"); }}>
                <User size={20} /> Single Player
              </Btn>
              <p className="-mt-1 text-center text-[11px] text-white/45">Humans या robots vs तुम — score बनाओ</p>
              <Btn color="blue" className="w-full !py-4 !text-lg" onClick={() => { audio.init(); audio.playClick(); setError(""); setScreen("onlineSetup"); }}>
                <Globe size={20} /> 1v1 Online <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px]">P2P • No login</span>
              </Btn>
              <p className="-mt-1 text-center text-[11px] text-white/45">4-digit code से दोस्त से — 3 rounds</p>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <Btn color="ghost" onClick={() => { audio.playClick(); setScreen("settings"); }}>
                  <SettingsIcon size={18} /> Settings
                </Btn>
                <Btn color="ghost" onClick={() => { audio.playClick(); setScreen("howto"); }}>
                  <HelpCircle size={18} /> How to Play
                </Btn>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-2 text-center">
              {(["easy", "medium", "hard"] as Difficulty[]).map((d) => (
                <div key={d} className="rounded-xl bg-white/5 p-2.5">
                  <Medal size={14} className="mx-auto mb-1 text-amber-300" />
                  <div className="font-mono text-lg font-black">{getBest(d)}</div>
                  <div className="text-[10px] font-bold text-white/50">BEST {DIFFS[d].label.toUpperCase()}</div>
                </div>
              ))}
            </div>
            <div className="mt-4 rounded-xl bg-white/5 p-3 text-xs leading-relaxed text-white/60">
              📱 HTTPS link • फोन <b>landscape (आड़ा)</b> • अच्छी रोशनी • 3–8m दूरी।
              Camera सिर्फ़ phone में process होती है — कोई video upload नहीं।
            </div>
          </div>
        </div>
      )}

      {/* ============ SETTINGS ============ */}
      {screen === "settings" && (
        <div className="h-full overflow-y-auto nice-scroll p-5">
          <div className="mx-auto max-w-md">
            <div className="flex items-center gap-2">
              <button onClick={() => setScreen("menu")} className="rounded-lg bg-white/10 p-2.5 hover:bg-white/20"><ArrowLeft size={18} /></button>
              <h2 className="text-xl font-black">⚙️ Settings</h2>
            </div>
            <div className="mt-4 space-y-4">
              <div className="rounded-2xl border border-white/12 bg-white/5 p-4">
                <div className="mb-1 flex items-center justify-between text-sm font-bold">
                  <span className="flex items-center gap-2"><Crosshair size={16} className="text-emerald-400" /> Aim Sensitivity</span>
                  <span className="font-mono text-emerald-300">{settings.sensitivity.toFixed(1)}x</span>
                </div>
                <input type="range" min={0.5} max={2} step={0.1} value={settings.sensitivity}
                  onChange={(e) => setSettings({ ...settings, sensitivity: Number(e.target.value) })} className="w-full" />
                <p className="mt-1 text-[11px] text-white/45">ज़्यादा = दूर से भी lock; कम = सिर्फ़ सटीक निशाने पर</p>
              </div>
              <div className="rounded-2xl border border-white/12 bg-white/5 p-4">
                <div className="mb-1 flex items-center justify-between text-sm font-bold">
                  <span className="flex items-center gap-2"><Volume2 size={16} className="text-amber-300" /> Sound</span>
                  <Toggle on={settings.sound} onClick={() => { const s = { ...settings, sound: !settings.sound }; setSettings(s); audio.init(); audio.playClick(); }} />
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <VolumeX size={14} className="text-white/40" />
                  <input type="range" min={0} max={1} step={0.05} value={settings.volume}
                    onChange={(e) => setSettings({ ...settings, volume: Number(e.target.value) })} className="w-full" />
                  <Volume2 size={14} className="text-white/40" />
                </div>
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-white/12 bg-white/5 p-4">
                <span className="flex items-center gap-2 text-sm font-bold"><Vibrate size={16} className="text-rose-400" /> Vibration <span className="text-[11px] font-normal text-white/40">(support वाले phone)</span></span>
                <Toggle on={settings.vibration} onClick={() => { setSettings({ ...settings, vibration: !settings.vibration }); buzz(50); }} />
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-white/12 bg-white/5 p-4">
                <span className="flex items-center gap-2 text-sm font-bold"><Activity size={16} className="text-cyan-300" /> FPS Counter <span className="text-[11px] font-normal text-white/40">(HUD में)</span></span>
                <Toggle on={settings.showFps} onClick={() => setSettings({ ...settings, showFps: !settings.showFps })} />
              </div>
              <div className="rounded-2xl border border-white/12 bg-white/5 p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-sm font-bold"><ScanLine size={16} className="text-emerald-400" /> Debug View</span>
                  <Toggle on={settings.showDebug} onClick={() => setSettings({ ...settings, showDebug: !settings.showDebug })} />
                </div>
                <p className="mt-1.5 text-[11px] text-white/45">पहचाना हिस्सा <span className="text-emerald-300 font-bold">हरे</span> में: hands, body parts, कपड़े के रंग, zoom-search box + evidence flags (P/H/S/M/C)</p>
              </div>
              <div className="rounded-2xl border border-white/12 bg-white/5 p-4">
                <div className="mb-2 text-sm font-bold">🎨 Graphics Quality</div>
                <div className="grid grid-cols-4 gap-2">
                  {(["auto", "high", "medium", "low"] as const).map((q) => (
                    <button key={q} onClick={() => { setSettings({ ...settings, quality: q }); audio.playClick(); }}
                      className={`rounded-lg px-2 py-2.5 text-xs font-extrabold capitalize ${settings.quality === q ? "bg-emerald-500 text-black" : "bg-white/10 text-white/70"}`}>
                      {q}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-white/45">Auto = धीमे phone पर खुद कम (हमेशा 30+ FPS का target)</p>
              </div>
              <Btn color="ghost" className="w-full" onClick={() => {
                (["easy", "medium", "hard"] as Difficulty[]).forEach((d) => setBest(d, 0));
                showBanner("Best scores reset ✓");
                setScreen("menu");
              }}>
                <RefreshCw size={16} /> Best Scores Reset
              </Btn>
            </div>
          </div>
        </div>
      )}

      {/* ============ HOW TO PLAY ============ */}
      {screen === "howto" && (
        <div className="h-full overflow-y-auto nice-scroll p-5">
          <div className="mx-auto max-w-md pb-10">
            <div className="flex items-center gap-2">
              <button onClick={() => setScreen("menu")} className="rounded-lg bg-white/10 p-2.5 hover:bg-white/20"><ArrowLeft size={18} /></button>
              <h2 className="text-xl font-black">📖 How to Play</h2>
            </div>
            <div className="mt-4 space-y-3 text-sm leading-relaxed text-white/80">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs space-y-1.5">
                <div className="flex gap-2"><Crosshair size={14} className="mt-0.5 shrink-0 text-rose-400" /><span>Crosshair target पर → <b>लाल lock + beep</b> → 0.3s hold → <b>AUTO fire</b> (या FIRE बटन दबाए रखो)</span></div>
                <div className="flex gap-2"><Zap size={14} className="mt-0.5 shrink-0 text-amber-300" /><span>3 guns: <b>🔫Pistol 12/15 • 🎯Rifle 30/10 • 💥Shotgun 6/40</b> पास से • <b>Headshot = दोगुना</b> • सबके 200 HP</span></div>
                <div className="flex gap-2"><Shield size={14} className="mt-0.5 shrink-0 text-emerald-400" /><span>Single में enemy भी मारता है — <b>फोन तेज़ हिलाओ (dodge)</b> या नज़र से हटो (hide)</span></div>
              </div>
              <div className="rounded-xl bg-white/5 p-3">
                <b className="text-white">🎯 Single Player</b>
                <ol className="mt-1 list-decimal pl-5 text-xs space-y-1">
                  <li>Difficulty चुनो (Easy/Medium/Hard) + robots: Auto/On/Off</li>
                  <li>Camera में दिखते humans = targets (हर एक के ऊपर अलग HP bar)</li>
                  <li>Target frame से बाहर जाकर लौटे → HP याद रहता है</li>
                  <li>HP 0 → ELIMINATED + points • 6s बाद respawn • तुम्हारे 200 HP</li>
                  <li>Score/accuracy/headshots + best score save</li>
                </ol>
              </div>
              <div className="rounded-xl bg-white/5 p-3">
                <b className="text-white">🌐 1v1 Online (P2P — कोई login नहीं)</b>
                <ol className="mt-1 list-decimal pl-5 text-xs space-y-1">
                  <li>एक Create (4-digit code), दूसरा Join — सीधा phone-to-phone link</li>
                  <li>अलग रंग की पट्टी (लाल/नीली) + opponent का रंग scan</li>
                  <li>Damage <b>सिर्फ़ opponent के रंग</b> वाले human को — अजनबी safe</li>
                  <li>Ready → 3-2-1 → <b>3 rounds</b> (पहले 2 जीतो) • 90s timer</li>
                  <li>Host दोनों का HP तय करता है — दोनों तरफ एक जैसा</li>
                  <li>Link टूटे → 15s auto-reconnect • Rematch button</li>
                </ol>
              </div>
              <div className="rounded-xl bg-white/5 p-3 text-xs">
                <b className="text-white">💡 Pro tips:</b> धूप/ट्यूबलाइट • चौड़ी (4-5") पट्टी • 3-8m दूरी • landscape + दोनों हाथ • Chrome/Safari latest।
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============ SINGLE SETUP ============ */}
      {screen === "singleSetup" && (
        <div className="h-full overflow-y-auto nice-scroll p-5">
          <div className="mx-auto max-w-md pb-10">
            <div className="flex items-center gap-2">
              <button onClick={() => setScreen("menu")} className="rounded-lg bg-white/10 p-2.5 hover:bg-white/20"><ArrowLeft size={18} /></button>
              <h2 className="text-xl font-black">🎯 Single Player</h2>
            </div>
            <label className="mt-4 block text-xs font-bold text-white/60">LEVEL चुनो</label>
            <div className="mt-1.5 space-y-2">
              {(["easy", "medium", "hard"] as Difficulty[]).map((d) => (
                <button key={d} onClick={() => { setDifficulty(d); audio.init(); audio.playClick(); }}
                  className={`w-full rounded-xl border-2 p-3.5 text-left ${difficulty === d ? "border-emerald-500 bg-emerald-500/15 shadow-[0_0_16px_rgba(34,255,136,0.35)]" : "border-white/12 bg-white/5 opacity-70"}`}>
                  <div className="flex items-center justify-between">
                    <span className="text-lg font-black">{d === "easy" ? "🟢" : d === "medium" ? "🟡" : "🔴"} {DIFFS[d].label}</span>
                    <span className="flex items-center gap-1 text-xs text-amber-300"><Medal size={12} /> Best {getBest(d)}</span>
                  </div>
                  <div className="text-xs text-white/60">{DIFFS[d].hi} • enemy: हर {DIFFS[d].fireEvery}s में {Math.round(DIFFS[d].acc * 100)}% निशाना, {DIFFS[d].dmg} damage • kill +{DIFFS[d].killBonus}</div>
                </button>
              ))}
            </div>
            <label className="mt-4 block text-xs font-bold text-white/60">🤖 PRACTICE ROBOTS <span className="font-normal">(कोई human न हो तो)</span></label>
            <div className="mt-1.5 grid grid-cols-3 gap-2">
              {(["auto", "on", "off"] as RobotsMode[]).map((r) => (
                <button key={r} onClick={() => { setRobotsMode(r); audio.playClick(); }}
                  className={`rounded-xl px-2 py-3 text-xs font-extrabold ${robotsMode === r ? "bg-cyan-500 text-black" : "bg-white/10 text-white/70"}`}>
                  {r === "auto" ? "AUTO\n(human न हो तो)" : r === "on" ? "हमेशा ON\n(+humans)" : "OFF\n(sirf humans)"}
                </button>
              ))}
            </div>
            <Btn color="green" className="mt-5 w-full pulse-glow" onClick={() => goPermission("single")}>
              <Play size={18} /> आगे — Camera चालू करो <ChevronRight size={18} />
            </Btn>
          </div>
        </div>
      )}

      {/* ============ ONLINE SETUP ============ */}
      {screen === "onlineSetup" && (
        <div className="h-full overflow-y-auto nice-scroll p-5">
          <div className="mx-auto max-w-md pb-10">
            <div className="flex items-center gap-2">
              <button onClick={() => setScreen("menu")} className="rounded-lg bg-white/10 p-2.5 hover:bg-white/20"><ArrowLeft size={18} /></button>
              <h2 className="text-xl font-black">🌐 1v1 Online <span className="text-xs font-bold text-emerald-300">P2P • No login</span></h2>
            </div>
            {error && <div className="mt-3 rounded-xl border border-rose-500/50 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}
            {busy && <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 p-3 text-sm"><RefreshCw size={16} className="animate-spin" /> {busy}</div>}
            <label className="mt-3 block text-xs font-bold text-white/60">1️⃣ तुम्हारा नाम</label>
            <input value={playerName} onChange={(e) => setPlayerName(e.target.value)} placeholder="जैसे: Arjun" maxLength={14}
              className="mt-1.5 mb-4 w-full rounded-xl border border-white/20 bg-white/5 px-4 py-3 text-lg font-bold outline-none placeholder:text-white/25 focus:border-emerald-400" />
            <label className="text-xs font-bold text-white/60">2️⃣ तुम्हारी पट्टी का रंग</label>
            <div className="mt-1.5 mb-4 grid grid-cols-2 gap-3">
              <button onClick={() => { setMyColor("red"); audio.init(); audio.playClick(); }}
                className={`rounded-xl border-2 p-3 font-extrabold ${myColor === "red" ? "border-rose-500 bg-rose-600/25 shadow-[0_0_16px_rgba(255,45,85,0.5)]" : "border-white/15 bg-white/5 opacity-60"}`}>
                🔴 लाल पट्टी
              </button>
              <button onClick={() => { setMyColor("blue"); audio.init(); audio.playClick(); }}
                className={`rounded-xl border-2 p-3 font-extrabold ${myColor === "blue" ? "border-sky-500 bg-blue-600/25 shadow-[0_0_16px_rgba(45,123,255,0.5)]" : "border-white/15 bg-white/5 opacity-60"}`}>
                🔵 नीली पट्टी
              </button>
            </div>
            <p className="-mt-2 mb-4 text-[11px] text-white/45">Opponent दूसरा रंग पहनेगा — match से पहले उसका रंग scan करोगे</p>
            <label className="text-xs font-bold text-white/60">3️⃣ Room <span className="font-normal">(code से सीधा P2P link — कोई server account नहीं)</span></label>
            <div className="mt-1.5 mb-3"><Btn color="green" className="w-full" onClick={prepareCreate}><Plus size={18} /> Create Room (Host)</Btn></div>
            <div className="flex gap-2">
              <input value={roomInput} onChange={(e) => setRoomInput(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="code" inputMode="numeric"
                className="w-28 rounded-xl border border-white/20 bg-white/5 px-3 py-3 text-center text-xl font-mono font-bold tracking-[0.3em] outline-none placeholder:text-white/25 focus:border-emerald-400" />
              <Btn color="blue" className="flex-1" onClick={prepareJoin}><LogIn size={18} /> Join Room</Btn>
            </div>
          </div>
        </div>
      )}

      {/* ============ PERMISSIONS ============ */}
      {screen === "permission" && (
        <div className="h-full overflow-y-auto nice-scroll p-5">
          <div className="mx-auto max-w-md pb-10">
            <div className="flex items-center gap-2">
              <button onClick={() => setScreen(mode === "single" ? "singleSetup" : "onlineSetup")} className="rounded-lg bg-white/10 p-2.5 hover:bg-white/20"><ArrowLeft size={18} /></button>
              <h2 className="text-xl font-black">Camera + Motion</h2>
            </div>
            <p className="mt-1 text-sm text-white/60">Back camera + gyroscope (gun sway, dodge) के लिए permission दो। AI model: {Math.round(poseProgress * 100)}%</p>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/15">
              <div className="h-full bg-emerald-400 transition-all" style={{ width: `${poseProgress * 100}%` }} />
            </div>
            {benchChip && <div className="mt-1.5 w-fit rounded-full bg-white/10 px-3 py-1 text-[11px] font-bold text-cyan-300">⚡ {benchChip}</div>}
            {modelError && (
              <div className="mt-2 rounded-xl border border-rose-500/50 bg-rose-500/10 p-3 text-sm">
                <div className="text-rose-200">AI model load नहीं हुआ ({modelError}) — app चालू रहेगी।</div>
                <Btn color="red" className="mt-2 w-full !py-2.5" onClick={() => initPose(true)}><RefreshCw size={15} /> Retry Model Load</Btn>
              </div>
            )}
            {error && (
              <div className="mt-3 rounded-xl border border-rose-500/50 bg-rose-500/10 p-3 text-sm text-rose-200">
                {error}
                <Btn color="red" className="mt-2 w-full !py-2.5" onClick={requestCamera}><RefreshCw size={15} /> Retry Camera</Btn>
              </div>
            )}
            <div className="relative mt-4 overflow-hidden rounded-2xl border border-white/15 bg-black aspect-video">
              <video ref={permVideoRef} playsInline muted autoPlay className="h-full w-full object-cover" />
              {!camGranted && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/50">
                  <Camera size={36} />
                  <span className="text-sm">Camera preview यहाँ दिखेगा</span>
                </div>
              )}
            </div>
            <div className="mt-4 space-y-2.5">
              <Btn color={camGranted ? "ghost" : "green"} className="w-full" onClick={requestCamera}>
                {camGranted ? <Check size={18} /> : <Camera size={18} />}
                {camGranted ? "Camera ON ✓" : "📷 Back Camera चालू करो"}
              </Btn>
              <Btn color={motionGranted ? "ghost" : "blue"} className="w-full" onClick={requestMotion}>
                {motionGranted ? <Check size={18} /> : <Activity size={18} />}
                {motionGranted ? `Motion ON ✓ (${motionLive})` : "📳 Motion Sensor (iPhone: tap पर Allow)"}
              </Btn>
            </div>
            <div className="mt-4 flex gap-2">
              <Btn color="ghost" onClick={() => setScreen("menu")}>Menu</Btn>
              <Btn color="green" className="flex-1" disabled={!camGranted} onClick={() => {
                audio.playClick(); setError("");
                if (mode === "single") enterGame();
                else setScreen("lobby");
              }}>
                {mode === "single" ? "▶ खेल शुरू करो" : "आगे: Lobby"} <ChevronRight size={18} />
              </Btn>
            </div>
          </div>
        </div>
      )}

      {/* ============ LOBBY ============ */}
      {screen === "lobby" && (
        <div className="h-full overflow-y-auto nice-scroll p-5">
          <div className="mx-auto max-w-md pb-10">
            <h2 className="text-xl font-black">Lobby {isHost ? "(तुम Host 👑)" : "(Guest)"}</h2>
            {error && <div className="mt-3 rounded-xl border border-rose-500/50 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}
            <div className="mt-3 rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-center">
              <div className="text-xs font-bold text-emerald-300">ROOM CODE {netStatus === "creating" || netStatus === "joining" ? "…" : ""}</div>
              <div className="font-mono text-5xl font-black tracking-[0.25em]">{roomCode || "····"}</div>
              <div className="mt-1 flex items-center justify-center gap-2 text-xs font-bold">
                <span className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 ${netStatus === "connected" ? "bg-emerald-500/20 text-emerald-300" : netStatus === "failed" ? "bg-rose-500/20 text-rose-300" : netStatus === "reconnecting" ? "bg-amber-500/20 text-amber-300" : "bg-white/10 text-white/60"}`}>
                  {netStatus === "connected" ? <Wifi size={12} /> : netStatus === "failed" ? <WifiOff size={12} /> : <RefreshCw size={12} className="animate-spin" />}
                  {netStatus === "connected" ? `P2P connected${rtt ? ` • ${rtt}ms` : ""}` : netStatus === "waiting" ? "Opponent का इंतज़ार…" : netStatus === "creating" ? "Room बन रहा…" : netStatus === "joining" ? "Join हो रहा…" : netStatus === "reconnecting" ? `Reconnect… ${reconnectLeft}s` : "Failed"}
                </span>
              </div>
              <div className="mt-3 flex gap-2">
                <Btn color="ghost" className="flex-1" onClick={copyCode}><Copy size={16} /> Copy</Btn>
                <Btn color="blue" className="flex-1" onClick={shareRoom}><Share2 size={16} /> Share</Btn>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3">
                <div className="flex items-center gap-1.5 text-xs font-bold text-white/60"><User size={12} /> तुम {isHost ? "👑" : ""}</div>
                <div className="mt-1 truncate font-extrabold">{playerName}</div>
                <div className="text-xs">{myColorName} पट्टी</div>
                <div className={`mt-1.5 rounded-lg px-2 py-1 text-center text-xs font-bold ${myReady ? "bg-emerald-500/25 text-emerald-300" : "bg-white/10 text-white/50"}`}>
                  {myReady ? "✅ READY" : "⏳ Not ready"}
                </div>
              </div>
              <div className="rounded-xl border border-white/15 bg-white/5 p-3">
                <div className="flex items-center gap-1.5 text-xs font-bold text-white/60"><Users size={12} /> Opponent</div>
                {oppName ? (
                  <>
                    <div className="mt-1 truncate font-extrabold">{oppName}</div>
                    <div className="text-xs">{oppColorName} पट्टी</div>
                    <div className={`mt-1.5 rounded-lg px-2 py-1 text-center text-xs font-bold ${oppReady ? "bg-emerald-500/25 text-emerald-300" : "bg-white/10 text-white/50"}`}>
                      {oppReady ? "✅ READY" : "⏳ Not ready"}
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-sm text-white/40"><RefreshCw size={16} className="mb-1 animate-spin" /> जुड़ रहा…</div>
                )}
              </div>
            </div>

            {colorClash && (
              <div className="mt-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-xs">
                ⚠️ <b>दोनों ने {myColorName} चुना!</b> अलग-अलग रंग ज़रूरी है।
                <Btn color="amber" className="mt-2 w-full !py-2.5" onClick={swapMyColor}><RefreshCw size={15} /> मेरा रंग बदलो ({opposite(myColor) === "red" ? "🔴 लाल" : "🔵 नीली"})</Btn>
              </div>
            )}

            {/* scan opponent garments */}
            <div className="mt-3 rounded-xl border border-white/15 bg-white/5 p-3">
              <div className="text-sm font-bold">🎨 Opponent कपड़े scan <span className="text-[11px] font-normal text-white/50">(पट्टी {oppColorName})</span></div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-[11px] font-bold">
                <div className={`rounded-lg p-2 ${calibration && calibration.samples > 0 ? "bg-emerald-500/20 text-emerald-300" : "bg-white/10 text-white/50"}`}>
                  👕 शर्ट<br />{calibration && calibration.samples > 0 ? `✅ ${Math.round(calibration.quality * 100)}%` : "—"}
                </div>
                <div className={`rounded-lg p-2 ${pantsCal ? "bg-emerald-500/20 text-emerald-300" : "bg-white/10 text-white/50"}`}>
                  👖 पैंट<br />{pantsCal ? `✅ ${Math.round(pantsCal.quality * 100)}%` : "—"}
                </div>
                <div className={`rounded-lg p-2 ${shoesCal ? "bg-emerald-500/20 text-emerald-300" : "bg-white/10 text-white/50"}`}>
                  👟 जूते<br />{shoesCal ? `✅ ${Math.round(shoesCal.quality * 100)}%` : "—"}
                </div>
              </div>
              <p className="mt-1.5 text-[11px] text-white/50">शर्ट ज़रूरी • पैंट-जूते optional (छुपे enemy की पहचान में मदद)</p>
              <Btn color="blue" className="mt-2 w-full !py-2.5" disabled={!oppName} onClick={() => { setScanOpen(true); audio.playClick(); later(() => attachVideos(), 120); }}>
                <ScanLine size={16} /> {calibration && calibration.samples > 0 ? "फिर से Scan" : "🔍 कपड़े Scan करो"}
              </Btn>
            </div>

            <div className="mt-4 flex gap-2">
              <Btn color="ghost" onClick={leaveToMenu}>← Leave</Btn>
              <Btn color="green" className="flex-1 pulse-glow" disabled={!oppName} onClick={toggleReady}>
                <Check size={18} /> {myReady ? "Un-ready" : "✅ READY"}
              </Btn>
            </div>
            <p className="mt-2 text-center text-[11px] text-white/40">दोनों Ready → Host countdown शुरू करेगा → 3 rounds (पहले 2 जीतो)</p>
          </div>

          {/* scan overlay */}
          {scanOpen && (
            <div className="fixed inset-0 z-[90] bg-black">
              <video ref={scanVideoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full object-cover" />
              <div className="absolute inset-0 hud-vignette" />
              <div className="absolute left-1/2 top-1/2 h-44 w-52 -translate-x-1/2 -translate-y-1/2">
                <div className="absolute inset-0 rounded-xl border-2 border-dashed border-emerald-400/80" />
                <div className="scan-line absolute left-2 right-2 h-0.5 bg-emerald-400 shadow-[0_0_12px_rgba(34,255,136,1)]" />
                <div className="absolute -top-7 left-0 right-0 text-center text-xs font-bold text-emerald-300">
                  {scanTarget === "shirt" ? "👕 शर्ट/पट्टी" : scanTarget === "pants" ? "👖 पैंट" : "👟 जूते"} यहाँ लाओ
                </div>
              </div>
              <div className="absolute left-0 right-0 top-0 bg-gradient-to-b from-black/85 to-transparent p-4">
                <h2 className="text-lg font-black">Opponent कपड़े Scan</h2>
                <p className="text-xs text-white/70">2–3m • scan के दौरान सामने → पीछे → बगल घुमाओ (multi-view)</p>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {(["shirt", "pants", "shoes"] as GarmentKind[]).map((gk) => (
                    <button
                      key={gk}
                      disabled={scanning}
                      onClick={() => { setScanTarget(gk); audio.playClick(); }}
                      className={`rounded-lg px-2 py-2 text-xs font-extrabold ${scanTarget === gk ? "bg-emerald-500 text-black" : "bg-white/15 text-white/80"}`}
                    >
                      {gk === "shirt" ? "👕 शर्ट" : gk === "pants" ? "👖 पैंट" : "👟 जूते"}
                      {(gk === "shirt" && calibration && calibration.samples > 0) || (gk === "pants" && pantsCal) || (gk === "shoes" && shoesCal) ? " ✓" : ""}
                    </button>
                  ))}
                </div>
              </div>
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/90 to-transparent p-4">
                <div className="mx-auto max-w-md">
                  <div className="mb-2.5 flex items-center gap-3 rounded-xl border border-white/15 bg-black/60 p-2.5">
                    <div className="h-10 w-10 shrink-0 rounded-lg border border-white/30" style={{ background: liveRgb }} />
                    <div className="text-xs">
                      <div className="font-bold text-white/90">{liveHint}</div>
                      <div className="text-white/50">
                        {(scanTarget === "shirt" ? calibration : scanTarget === "pants" ? pantsCal : shoesCal)?.samples
                          ? `✅ Calibrated • quality ${Math.round(((scanTarget === "shirt" ? calibration : scanTarget === "pants" ? pantsCal : shoesCal)?.quality ?? 0) * 100)}%`
                          : `Target: ${scanTarget === "shirt" ? `शर्ट ${oppColorName}` : scanTarget === "pants" ? "पैंट" : "जूते"}`}
                      </div>
                    </div>
                  </div>
                  {scanning && <div className="mb-2.5 h-2 overflow-hidden rounded-full bg-white/15"><div className="h-full bg-emerald-400" style={{ width: `${scanPct}%` }} /></div>}
                  <div className="flex gap-2">
                    <Btn color="ghost" onClick={() => { setScanOpen(false); setScanning(false); }}>← Back</Btn>
                    <Btn color="green" className="flex-1" disabled={scanning} onClick={startScan}>
                      <ScanLine size={18} /> {scanning ? `Scanning… ${scanPct}%` : `🔍 ${scanTarget === "shirt" ? "शर्ट" : scanTarget === "pants" ? "पैंट" : "जूते"} Scan`}
                    </Btn>
                    {calibration && (
                      <Btn color="blue" onClick={() => { setScanOpen(false); setScanning(false); audio.playLock(); }}>Done ✓</Btn>
                    )}
                  </div>
                  <button className="mt-2 w-full text-center text-xs text-white/50 underline"
                    onClick={() => { setCalibration(defaultProfile(oppColor)); setScanOpen(false); audio.playClick(); }}>
                    Skip — default {oppColorName} profile
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ GAME ============ */}
      {screen === "game" && (
        <div className="hud-scanlines relative h-full w-full overflow-hidden bg-black">
          {/* auto-rotate बंद + फोन आड़ा → पूरी screen smooth ±90° (match reset नहीं) */}
          <div
            className={`rot-smooth absolute inset-0 ${displayRot !== 0 ? "force-rot" : ""}`}
            style={displayRot !== 0 ? ({ "--rot": `${displayRot}deg` } as React.CSSProperties) : undefined}
          >
          <div ref={stageRef} className="absolute inset-0 will-change-transform">
            <div className={`zoom-smooth absolute inset-0 ${zoom === 2 ? "zoomed" : ""}`}>
              <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 h-full w-full object-cover" />
              <canvas ref={overlayRef} className="absolute inset-0 h-full w-full" />
            </div>
            <canvas ref={threeRef} className="absolute inset-0 h-full w-full" />
          </div>
          <div className="hud-vignette pointer-events-none absolute inset-0" />

          {flashRed > 0 && (
            <div key={flashRed} className="damage-flash pointer-events-none absolute inset-0"
              style={{ background: "radial-gradient(ellipse at center, rgba(255,0,30,0.12) 40%, rgba(255,0,30,0.75) 100%)" }} />
          )}
          {myHP <= 50 && phase === "playing" && (
            <div className="pointer-events-none absolute inset-0 animate-pulse" style={{ background: "radial-gradient(ellipse at center, transparent 55%, rgba(255,0,30,0.45) 100%)" }} />
          )}

          {displayRot === 0 && (
            <div className="landscape-only-hint pointer-events-none absolute left-1/2 top-16 z-30 -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-xs font-bold text-amber-300">
              <RotateCcw size={14} /> फोन आड़ा (landscape) पकड़ो
            </div>
          )}

          {/* TOP HUD */}
          <div className="absolute left-0 right-0 top-0 p-2.5 pt-[max(0.6rem,env(safe-area-inset-top))]">
            <div className="mx-auto flex max-w-3xl items-start gap-2.5">
              <HpBar hp={myHP} max={HP_MAX} color={mode === "online" ? myColor : "green"} label={`YOU • ${mode === "single" ? DIFFS[difficulty].label : playerName}`} />
              <div className="flex flex-col items-center pt-0.5">
                {mode === "single" ? (
                  <>
                    <div className="flex items-center gap-1 rounded-lg bg-black/60 px-2 py-1 font-mono text-xs font-bold">
                      <Timer size={11} /> {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
                    </div>
                    <div className="mt-1 flex items-center gap-1 rounded-lg bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-black text-amber-300">
                      <Sparkles size={10} /> {score}
                    </div>
                    <div className="mt-0.5 text-[10px] font-bold text-white/60">💀{kills}{settings.showFps ? ` • ${fps}FPS` : ""} • {effQuality}</div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-1 rounded-lg bg-black/60 px-2 py-1 font-mono text-xs font-bold">
                      <Timer size={11} /> {timeLeft}s
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11px] font-black">
                      <Swords size={11} className="text-white/60" />
                      <span className="text-emerald-300">{"●".repeat(wh)}{"○".repeat(Math.max(0, WINS_NEEDED - wh))}</span>
                      <span className="text-white/50">R{round}</span>
                      <span className="text-rose-400">{"●".repeat(wg)}{"○".repeat(Math.max(0, WINS_NEEDED - wg))}</span>
                    </div>
                    <div className={`mt-0.5 flex items-center gap-1 text-[10px] font-bold ${linkUpRef.current || netStatus === "connected" ? "text-emerald-300" : "text-amber-300"}`}>
                      {netStatus === "connected" ? <Wifi size={10} /> : <WifiOff size={10} />}
                      {netStatus === "connected" ? `${settings.showFps ? `${fps}FPS` : "P2P"}${rtt ? ` • ${rtt}ms` : ""}` : netStatus === "reconnecting" ? `reconnect ${reconnectLeft}s` : netStatus}
                    </div>
                  </>
                )}
              </div>
              {mode === "online" ? (
                <HpBar hp={oppHP} max={HP_MAX} color={oppColor} label={oppName || "Opponent"} right />
              ) : (
                <div className="flex-1 rounded-xl border border-white/15 bg-black/55 px-2.5 py-1.5 text-center">
                  <div className="flex items-center justify-center gap-1 text-[10px] font-bold text-white/60"><Bot size={11} /> TARGETS</div>
                  <div className="font-mono text-xl font-black leading-none">{trackerRef.current?.aliveCount() ?? 0}</div>
                  <div className="text-[10px] text-white/50">{GUN_SPECS[gunKind].icon} {GUN_SPECS[gunKind].name} • Head ×2</div>
                </div>
              )}
            </div>
            <div className="mx-auto mt-1.5 w-fit max-w-[92%] rounded-full border border-white/20 bg-black/65 px-3 py-1 text-center text-[11px] font-bold backdrop-blur">
              <span className={locked ? "text-rose-400" : "text-emerald-300"}>
                {locked ? `🔒 LOCKED ${lockZone === "head" ? "— HEADSHOT!" : lockZone === "chest" ? "— CHEST" : "— LIMB"} • AUTO FIRE` : `◉ ${detectLabel}`}
              </span>
            </div>
            {qualityToast && (
              <div className="mx-auto mt-1 w-fit max-w-[92%] rounded-full bg-black/70 px-3 py-1 text-center text-[10px] text-amber-300">{qualityToast}</div>
            )}
            {detectError && (
              <div className="mx-auto mt-1 flex w-fit max-w-[92%] items-center gap-2 rounded-full bg-rose-600/85 px-3 py-1.5 text-center text-[11px] font-bold">
                ⚠️ Detection रुक गया — game चालू है
                <button onClick={retryDetection} className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-black text-black">Retry</button>
              </div>
            )}
          </div>

          {/* CROSSHAIR + lock ring */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
            <div className="relative">
              <svg width="92" height="92" viewBox="0 0 92 92" className="absolute -left-[14px] -top-[14px]">
                <circle cx="46" cy="46" r="40" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="4" />
                <circle cx="46" cy="46" r="40" fill="none" stroke={locked ? "#ff2d55" : "#22ff88"} strokeWidth="4"
                  strokeLinecap="round" strokeDasharray={`${2 * Math.PI * 40}`} strokeDashoffset={`${2 * Math.PI * 40 * (1 - (locked ? 1 : lockPct / 100))}`}
                  transform="rotate(-90 46 46)" style={{ transition: "stroke-dashoffset 60ms linear" }} />
              </svg>
              <div className={`crosshair-ring relative flex h-16 w-16 items-center justify-center rounded-full border-[3px] ${locked ? "crosshair-locked border-rose-500" : "border-emerald-400/90"}`}>
                <div className={`h-1.5 w-1.5 rounded-full ${locked ? "bg-rose-500" : "bg-emerald-400"}`} />
                <div className="absolute left-1/2 top-[-9px] h-[7px] w-[2px] -translate-x-1/2" style={{ background: locked ? "#ff2d55" : "#22ff88" }} />
                <div className="absolute bottom-[-9px] left-1/2 h-[7px] w-[2px] -translate-x-1/2" style={{ background: locked ? "#ff2d55" : "#22ff88" }} />
                <div className="absolute left-[-9px] top-1/2 h-[2px] w-[7px] -translate-y-1/2" style={{ background: locked ? "#ff2d55" : "#22ff88" }} />
                <div className="absolute right-[-9px] top-1/2 h-[2px] w-[7px] -translate-y-1/2" style={{ background: locked ? "#ff2d55" : "#22ff88" }} />
              </div>
            </div>
            {locked && (
              <div className="absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] font-black text-rose-400">
                {settings.autoFire ? "⚡ FIRING ⚡" : "🎯 LOCK — FIRE दबाओ"}
              </div>
            )}
          </div>

          {hitmark > 0 && (
            <div key={hitmark} className="hitmarker-pop pointer-events-none absolute left-1/2 top-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2">
              <div className="absolute left-1/2 top-0 h-2.5 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_6px_#fff]" />
              <div className="absolute bottom-0 left-1/2 h-2.5 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_6px_#fff]" />
              <div className="absolute left-0 top-1/2 h-[2px] w-2.5 -translate-y-1/2 bg-white shadow-[0_0_6px_#fff]" />
              <div className="absolute right-0 top-1/2 h-[2px] w-2.5 -translate-y-1/2 bg-white shadow-[0_0_6px_#fff]" />
            </div>
          )}

          {dmgNums.map((d) => (
            <div key={d.id} className={`dmg-float pointer-events-none absolute font-black ${d.head ? "text-3xl text-amber-300" : "text-xl text-white"}`}
              style={{ left: d.x, top: d.y, transform: "translate(-50%,-50%)", textShadow: "0 0 10px rgba(0,0,0,0.9), 0 0 18px currentColor" }}>
              {d.head ? `HEADSHOT -${d.val}` : `-${d.val}`}
            </div>
          ))}

          {phase === "countdown" && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div key={countdown} className="countdown-pop font-black text-[7rem] text-emerald-400" style={{ textShadow: "0 0 40px rgba(34,255,136,0.8)" }}>
                {countdown > 0 ? countdown : "GO!"}
              </div>
            </div>
          )}

          {roundBanner.text && (
            <div key={roundBanner.id} className="round-flash pointer-events-none absolute left-1/2 top-[24%] -translate-x-1/2 whitespace-nowrap rounded-2xl bg-black/75 px-6 py-3 text-2xl font-black text-amber-300">
              {roundBanner.text}
            </div>
          )}

          {banner.text && phase !== "countdown" && !roundBanner.text && (
            <div key={banner.id} className="banner-anim pointer-events-none absolute left-1/2 top-[30%] -translate-x-1/2 whitespace-nowrap rounded-xl bg-black/70 px-5 py-2 text-lg font-black text-white">
              {banner.text}
            </div>
          )}

          {/* BOTTOM HUD */}
          <div className="absolute bottom-0 left-0 right-0 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="mx-auto flex max-w-3xl items-end justify-between gap-2">
              <div className="rounded-xl border border-white/20 bg-black/65 px-3.5 py-2 backdrop-blur">
                <div className="flex items-center gap-1.5 text-[10px] font-bold text-white/60">
                  <span>{GUN_SPECS[gunKind].icon} {GUN_SPECS[gunKind].name.toUpperCase()}</span>
                  {reloading && <span className="text-amber-300">• …</span>}
                </div>
                <div className={`font-mono text-3xl font-black leading-none ${ammo <= GUN_SPECS[gunKind].mag * 0.25 ? "text-rose-400" : "text-white"}`}>
                  {ammo}<span className="text-base text-white/40">/{GUN_SPECS[gunKind].mag}</span>
                </div>
                <div className="mt-1 flex gap-[3px]">
                  {Array.from({ length: 10 }).map((_, i) => (
                    <div key={i} className={`h-2.5 w-2 rounded-sm ${i < Math.ceil((ammo / GUN_SPECS[gunKind].mag) * 10) ? "bg-amber-400" : "bg-white/15"}`} />
                  ))}
                </div>
              </div>
              <div className="flex items-end gap-2">
                <div className="flex flex-col gap-2">
                  <button
                    onClick={() => { setSettings((s) => ({ ...s, autoFire: !s.autoFire })); audio.playClick(); }}
                    className={`rounded-lg px-3 py-1.5 text-[11px] font-black backdrop-blur active:scale-95 ${settings.autoFire ? "bg-emerald-500/80 text-black" : "bg-white/15 text-white/80 border border-white/25"}`}
                    title="Auto fire on/off"
                  >
                    AUTO {settings.autoFire ? "ON" : "OFF"}
                  </button>
                  <button
                    onClick={() => switchGun()}
                    className="rounded-lg border border-cyan-500/50 bg-cyan-500/20 px-3 py-1.5 text-[11px] font-black text-cyan-200 backdrop-blur active:scale-95"
                    title="Gun बदलो"
                  >
                    🔄 {GUN_SPECS[GUN_ORDER[(GUN_ORDER.indexOf(gunKind) + 1) % GUN_ORDER.length]].icon}
                  </button>
                  <button
                    onClick={() => { setZoom((z) => (z === 1 ? 2 : 1)); audio.playClick(); }}
                    className={`rounded-lg px-3 py-1.5 text-[11px] font-black backdrop-blur active:scale-95 ${zoom === 2 ? "bg-amber-500/80 text-black" : "bg-white/15 text-white/80 border border-white/25"}`}
                    title="2x zoom (दूर के enemy)"
                  >
                    🔍 {zoom}x
                  </button>
                </div>
                {mode === "single" && (
                  <button onClick={() => { setPaused(true); audio.playClick(); }} className="rounded-xl border border-white/20 bg-black/65 p-3 text-white/80 backdrop-blur active:scale-95" title="Pause">
                    <Pause size={18} />
                  </button>
                )}
                <button onClick={startReload} disabled={reloading || ammo >= GUN_SPECS[gunKind].mag}
                  className="flex items-center gap-1.5 rounded-xl border border-amber-500/60 bg-amber-500/25 px-4 py-3 font-extrabold text-amber-200 backdrop-blur active:scale-95 disabled:opacity-40">
                  <RefreshCw size={18} className={reloading ? "animate-spin" : ""} />
                  {reloading ? "…" : "RLD"}
                </button>
                <button
                  onPointerDown={(e) => { e.preventDefault(); firingHeldRef.current = true; tryManualFire(performance.now()); }}
                  onPointerUp={() => { firingHeldRef.current = false; }}
                  onPointerLeave={() => { firingHeldRef.current = false; }}
                  onPointerCancel={() => { firingHeldRef.current = false; }}
                  onContextMenu={(e) => e.preventDefault()}
                  className="flex h-[76px] w-[76px] touch-none select-none items-center justify-center rounded-full border-2 border-rose-500/70 bg-rose-600/40 font-black text-rose-100 shadow-[0_0_20px_rgba(255,45,85,0.5)] backdrop-blur active:scale-90 active:bg-rose-600/70"
                  title="Fire (दबाए रखो)"
                >
                  FIRE
                </button>
                <button onClick={quitToMenuFromGame} className="rounded-xl border border-white/20 bg-black/65 p-3 text-white/70 backdrop-blur active:scale-95" title="Quit">
                  <X size={18} />
                </button>
              </div>
            </div>
          </div>

          {/* PAUSE (single) */}
          {paused && mode === "single" && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/75 backdrop-blur-sm">
              <div className="w-72 rounded-2xl border border-white/15 bg-[#0b0f1c] p-5 text-center">
                <Pause size={32} className="mx-auto mb-2 text-amber-300" />
                <h3 className="text-xl font-black">PAUSED</h3>
                <p className="mb-4 text-xs text-white/50">Score {score} • 💀 {kills}</p>
                <div className="space-y-2">
                  <Btn color="green" className="w-full" onClick={() => { setPaused(false); audio.playClick(); }}><Play size={16} /> Resume</Btn>
                  <Btn color="blue" className="w-full" onClick={() => { audio.playClick(); enterGame(); }}><RotateCcw size={16} /> Restart</Btn>
                  <Btn color="ghost" className="w-full" onClick={quitToMenuFromGame}>Quit to Menu</Btn>
                </div>
              </div>
            </div>
          )}
          {displayRot !== 0 && (
            <div className="pointer-events-none absolute left-1/2 top-2 z-30 -translate-x-1/2 rounded-full bg-black/70 px-3 py-1 text-[10px] font-bold text-cyan-300">
              🔄 Auto-rotate: gravity landscape ({displayRot}°) {landscapeLayout ? "• wide gun" : ""}
            </div>
          )}
          </div>
        </div>
      )}

      {/* ============ GAME OVER ============ */}
      {screen === "over" && over && (
        <div className="flex h-full flex-col items-center justify-center overflow-y-auto bg-[radial-gradient(ellipse_at_center,#1a1030_0%,#05070f_65%)] p-6 text-center nice-scroll">
          {over.win || mode === "single" ? (
            mode === "single" ? <Target size={64} className="mb-3 text-cyan-300 drop-shadow-[0_0_25px_rgba(45,200,255,0.8)]" />
              : <Trophy size={64} className="mb-3 text-amber-300 drop-shadow-[0_0_25px_rgba(255,176,45,0.8)]" />
          ) : (
            <Skull size={64} className="mb-3 text-rose-500 drop-shadow-[0_0_25px_rgba(255,45,85,0.8)]" />
          )}
          <h2 className={`text-5xl font-black ${over.win ? "text-amber-300" : mode === "single" ? "text-cyan-300" : "text-rose-400"}`}>
            {over.title}
          </h2>
          <p className="mt-2 text-white/70">{over.sub}</p>
          {mode === "online" && <p className="mt-1 font-mono text-2xl font-black">Rounds: {over.rounds}</p>}
          {mode === "single" && (
            <div className="mt-2 flex items-center gap-2 rounded-full bg-amber-500/15 px-4 py-1.5 font-mono text-2xl font-black text-amber-300">
              <Sparkles size={18} /> {over.score}
              {over.newBest && <span className="rounded bg-amber-400 px-2 py-0.5 font-sans text-xs font-black text-black">NEW BEST!</span>}
            </div>
          )}
          {mode === "single" && <p className="mt-1 flex items-center gap-1 text-xs text-white/50"><Medal size={12} /> Best ({DIFFS[difficulty].label}): {over.best}</p>}
          <div className="mt-4 grid w-full max-w-xs grid-cols-4 gap-2 text-center">
            <div className="rounded-xl bg-white/5 p-2.5">
              <div className="font-mono text-xl font-black">{over.shots}</div>
              <div className="text-[9px] font-bold text-white/50">SHOTS</div>
            </div>
            <div className="rounded-xl bg-white/5 p-2.5">
              <div className="font-mono text-xl font-black text-emerald-400">{over.acc}%</div>
              <div className="text-[9px] font-bold text-white/50">ACC</div>
            </div>
            <div className="rounded-xl bg-white/5 p-2.5">
              <div className="font-mono text-xl font-black text-amber-300">{over.heads}</div>
              <div className="text-[9px] font-bold text-white/50">HEADS</div>
            </div>
            <div className="rounded-xl bg-white/5 p-2.5">
              <div className="font-mono text-xl font-black text-rose-400">{over.kills}</div>
              <div className="text-[9px] font-bold text-white/50">{mode === "single" ? "KILLS" : "HITS"}</div>
            </div>
          </div>
          {busy && <div className="mt-3 flex items-center gap-2 text-sm text-white/70"><RefreshCw size={14} className="animate-spin" /> {busy}</div>}
          {error && <div className="mt-3 max-w-xs rounded-xl border border-rose-500/50 bg-rose-500/10 p-2.5 text-xs text-rose-200">{error}</div>}
          <div className="mt-6 flex w-full max-w-xs gap-2">
            {mode === "single" ? (
              <Btn color="green" className="flex-1" onClick={() => { audio.playClick(); enterGame(); }}>
                <RotateCcw size={18} /> फिर से खेलो
              </Btn>
            ) : (
              <Btn color="green" className="flex-1" onClick={rematchOnline}>
                <Swords size={18} /> Rematch
              </Btn>
            )}
            <Btn color="ghost" className="flex-1" onClick={leaveToMenu}>Menu</Btn>
          </div>
          {mode === "online" && <p className="mt-3 flex items-center gap-1 text-[11px] text-white/40"><Info size={11} /> Rematch से नया 3-round match — दोनों auto-join</p>}
        </div>
      )}
    </div>
  );
}
