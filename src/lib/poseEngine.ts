// MediaPipe on-device vision — pose_landmarker_lite + hand_landmarker + selfie_multiclass.
// Primary: Web Worker (Blob module worker, single-file safe) में तीनों models।
// Fallback: main thread पर सिर्फ़ pose (320px canvas, 8/s)।
// Busy हो तो नया frame drop। Crop/zoom search के लिए ROI echo।

import { PoseLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { lowMode, loadSettings } from "./settings";

// ⚠️ node_modules/@mediapipe/tasks-vision/package.json के version से match रखो
const MP_VERSION = "1.5.0";
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const ESM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const poseUrl = () => {
  let slow = false;
  try { slow = localStorage.getItem("ar_slow") === "1"; } catch { /* ignore */ }
  const m = lowMode() || (slow && loadSettings().quality === "auto") ? "lite" : "full";
  return `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${m}/float16/1/pose_landmarker_${m}.task`;
};
const HAND_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task";
const SEG_URL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite";

// selfie_multiclass labels: 0 bg, 1 hair, 2 body-skin, 3 face-skin, 4 clothes, 5 others
export const SEG_HUMAN = new Set([1, 2, 3, 4]);
export const SEG_GRID_COLS = 40;
export const SEG_GRID_ROWS = 23;

export interface ZoneBox {
  xMin: number; yMin: number; xMax: number; yMax: number;
}

export interface HitZones {
  found: boolean;
  full: ZoneBox;
  head: ZoneBox;
  chest: ZoneBox;
  armL: ZoneBox;
  armR: ZoneBox;
  legL: ZoneBox;
  legR: ZoneBox;
  centerX: number; centerY: number;
  chestCX: number; chestCY: number;
  headCX: number; headCY: number;
  visibility: number;
  pts?: number[]; // 33 landmarks flat [x,y,vis] — सटीक hit test के लिए
}

export const NO_ZONES: HitZones = {
  found: false,
  full: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  head: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  chest: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  armL: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  armR: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  legL: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  legR: { xMin: 0, yMin: 0, xMax: 0, yMax: 0 },
  centerX: 0.5, centerY: 0.5,
  chestCX: 0.5, chestCY: 0.5,
  headCX: 0.5, headCY: 0.3,
  visibility: 0,
};

export interface SegBlob {
  box: ZoneBox;
  dom: number; // dominant class 1..5
  ratio: number; // human fill 0..1
}

export interface SegResult {
  cols: number;
  rows: number;
  grid: Uint8Array; // 0 = bg, 1..5 dominant class
  blobs: SegBlob[];
}

export interface Roi {
  x: number; y: number; w: number; h: number;
}

export interface DetectTasks {
  pose: boolean;
  hand: boolean;
  seg: boolean;
}

const HEAD_IDXS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const CHEST_IDXS = [11, 12, 23, 24];
const ARM_L = [11, 13, 15, 17, 19, 21];
const ARM_R = [12, 14, 16, 18, 20, 22];
const LEG_L = [23, 25, 27, 29, 31];
const LEG_R = [24, 26, 28, 30, 32];

interface Pt { x: number; y: number }

function boxOf(points: Pt[], pad = 0.04): ZoneBox {
  if (points.length === 0) return { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return {
    xMin: Math.max(0, x0 - pad),
    yMin: Math.max(0, y0 - pad),
    xMax: Math.min(1, x1 + pad),
    yMax: Math.min(1, y1 + pad),
  };
}

/** Plain arrays [x,y,visibility][] से hit zones — worker + main दोनों के लिए। */
export function zonesFromArray(lm: number[][]): HitZones | null {
  if (!lm || lm.length < 10) return null;
  let visSum = 0;
  for (let i = 0; i < lm.length; i++) visSum += lm[i][2] ?? 1;
  const visibility = visSum / lm.length;
  const confident: Pt[] = [];
  for (let i = 0; i < lm.length; i++) {
    if ((lm[i][2] ?? 1) > 0.2) confident.push({ x: lm[i][0], y: lm[i][1] });
  }
  if (confident.length < 6) return null;
  // सिर्फ़ इंसान: कम से कम 5 landmarks साफ़ दिखें और चेहरा/कंधे/कूल्हे में से कुछ हो
  let strong = 0;
  for (let i = 0; i < lm.length; i++) if ((lm[i][2] ?? 1) > 0.5) strong++;
  const core = [0, 7, 8, 11, 12, 23, 24].some((i) => lm[i] && (lm[i][2] ?? 1) > 0.5);
  if (strong < 3 || !core) return null;
  const pts: number[] = [];
  for (let i = 0; i < 33; i++) pts.push(lm[i]?.[0] ?? 0, lm[i]?.[1] ?? 0, lm[i]?.[2] ?? (lm[i] ? 1 : 0));
  const at = (idxs: number[]): Pt[] => {
    const out: Pt[] = [];
    for (const i of idxs) {
      const p = lm[i];
      if (p) out.push({ x: p[0], y: p[1] });
    }
    return out;
  };
  const full = boxOf(confident, 0.05);
  const headPts = at(HEAD_IDXS);
  const head = headPts.length >= 3
    ? boxOf(headPts, 0.06)
    : { xMin: full.xMin, yMin: full.yMin, xMax: full.xMax, yMax: full.yMin + (full.yMax - full.yMin) * 0.22 };
  const chestPts = at(CHEST_IDXS);
  const chest = chestPts.length >= 2 ? boxOf(chestPts, 0.07) : full;
  const armL = boxOf(at(ARM_L), 0.05);
  const armR = boxOf(at(ARM_R), 0.05);
  const legL = boxOf(at(LEG_L), 0.05);
  const legR = boxOf(at(LEG_R), 0.05);
  return {
    found: true, full, head, chest, armL, armR, legL, legR,
    centerX: (full.xMin + full.xMax) / 2, centerY: (full.yMin + full.yMax) / 2,
    chestCX: (chest.xMin + chest.xMax) / 2, chestCY: (chest.yMin + chest.yMax) / 2,
    headCX: (head.xMin + head.xMax) / 2, headCY: (head.yMin + head.yMax) / 2,
    visibility, pts,
  };
}

/** 21 hand landmarks [x,y][] से palm box। */
export function handBoxFromArray(lm: number[][]): ZoneBox | null {
  if (!lm || lm.length < 12) return null;
  const pts: Pt[] = [];
  for (let i = 0; i < lm.length; i++) {
    const p = lm[i];
    if (p && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1) pts.push({ x: p[0], y: p[1] });
  }
  if (pts.length < 12) return null;
  return boxOf(pts, 0.03);
}

// ---------- Worker source (Blob, single-file safe, CDN ESM) ----------
function buildWorkerSource(): string {
  return `
import { FilesetResolver, PoseLandmarker, HandLandmarker, ImageSegmenter } from "${ESM_URL}";
let pose = null, hand = null, seg = null;
let delegate = "GPU";
const COLS = ${SEG_GRID_COLS}, ROWS = ${SEG_GRID_ROWS};
function isHuman(c) { return c === 1 || c === 2 || c === 3 || c === 4; }
// MediaPipe हर model के लिए ModuleFactory दोबारा माँगता है; cached import पर खुद set करो
self.import = async (u) => { const mod = await import(u); self.ModuleFactory = mod.default; };
async function makePose(vision, del) {
  return await PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "${poseUrl()}", delegate: del },
    runningMode: "VIDEO",
    numPoses: 2,
    minPoseDetectionConfidence: 0.4,
    minPosePresenceConfidence: 0.4,
    minTrackingConfidence: 0.5,
  });
}
async function makeHand(vision, del) {
  return await HandLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "${HAND_URL}", delegate: del },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}
async function makeSeg(vision, del) {
  return await ImageSegmenter.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "${SEG_URL}", delegate: del },
    runningMode: "VIDEO",
    outputCategoryMask: true,
    outputConfidenceMasks: false,
  });
}
onmessage = async (e) => {
  const m = e.data;
  if (!m) return;
  if (m.type === "init") {
    try {
      postMessage({ type: "progress", p: 0.08 });
      const vision = await FilesetResolver.forVisionTasks("${WASM_URL}", true);
      const dels = ["GPU", "CPU"];
      postMessage({ type: "progress", p: 0.3 });
      for (const del of dels) {
        try { pose = await makePose(vision, del); delegate = del; break; } catch (e1) { pose = null; }
      }
      if (!pose) throw new Error("pose load fail");
      postMessage({ type: "progress", p: 0.55 });
      for (const del of m.low ? [] : [delegate, "CPU"]) {
        try { hand = await makeHand(vision, del); break; } catch (e2) { hand = null; }
      }
      postMessage({ type: "progress", p: 0.8 });
      for (const del of m.low ? [] : [delegate, "CPU"]) {
        try { seg = await makeSeg(vision, del); break; } catch (e3) { seg = null; }
      }
      postMessage({ type: "ready", delegate, hand: !!hand, seg: !!seg });
    } catch (err) {
      postMessage({ type: "error", message: String((err && err.message) || err) });
    }
    return;
  }
  if (m.type === "detect") {
    const out = { type: "result", id: m.id, ts: m.ts, roi: m.roi || null, poses: [], hands: [], seg: null, ms: 0 };
    try {
      const t0 = performance.now();
      const tasks = m.tasks || { pose: true, hand: false, seg: false };
      if (tasks.pose && pose) {
        const res = pose.detectForVideo(m.bitmap, m.ts);
        const list = res.landmarks || [];
        for (let i = 0; i < list.length && i < 2; i++) {
          const arr = list[i];
          const o = new Array(arr.length);
          for (let j = 0; j < arr.length; j++) {
            const p = arr[j];
            o[j] = [p.x, p.y, p.visibility === undefined ? 1 : p.visibility];
          }
          out.poses.push(o);
        }
      }
      if (tasks.hand && hand) {
        try {
          const res = hand.detectForVideo(m.bitmap, m.ts);
          const list = res.landmarks || [];
          for (let i = 0; i < list.length && i < 2; i++) {
            const arr = list[i];
            const o = new Array(arr.length);
            for (let j = 0; j < arr.length; j++) o[j] = [arr[j].x, arr[j].y];
            out.hands.push(o);
          }
        } catch (e4) {}
      }
      if (tasks.seg && seg) {
        try {
          const res = seg.segmentForVideo(m.bitmap, m.ts);
          const mask = res.categoryMask;
          if (mask) {
            const mw = mask.width || 320, mh = mask.height || 180;
            const bytes = mask.getAsUint8Array();
            // coarse grid 40x23: dominant class per cell
            const grid = new Uint8Array(COLS * ROWS);
            const cw = mw / COLS, ch = mh / ROWS;
            for (let gy = 0; gy < ROWS; gy++) {
              for (let gx = 0; gx < COLS; gx++) {
                const counts = [0, 0, 0, 0, 0, 0];
                const x0 = Math.floor(gx * cw), x1 = Math.min(mw, Math.ceil((gx + 1) * cw));
                const y0 = Math.floor(gy * ch), y1 = Math.min(mh, Math.ceil((gy + 1) * ch));
                for (let y = y0; y < y1; y += 2) {
                  for (let x = x0; x < x1; x += 2) {
                    const c = bytes[y * mw + x];
                    if (c >= 0 && c < 6) counts[c]++;
                  }
                }
                let best = 0, bestN = 0;
                for (let c = 1; c < 6; c++) { if (counts[c] > bestN) { bestN = counts[c]; best = c; } }
                grid[gy * COLS + gx] = bestN > 0 && isHuman(best) ? best : (bestN > 4 && best === 5 ? 5 : 0);
              }
            }
            // connected blobs (BFS)
            const seen = new Uint8Array(COLS * ROWS);
            const blobs = [];
            for (let i = 0; i < COLS * ROWS && blobs.length < 6; i++) {
              if (seen[i] || grid[i] === 0) continue;
              let qx0 = 99, qy0 = 99, qx1 = -1, qy1 = -1, n = 0;
              const dc = [0, 0, 0, 0, 0, 0];
              const stack = [i];
              seen[i] = 1;
              while (stack.length) {
                const ci = stack.pop();
                const cx = ci % COLS, cy = (ci / COLS) | 0;
                if (cx < qx0) qx0 = cx; if (cy < qy0) qy0 = cy;
                if (cx > qx1) qx1 = cx; if (cy > qy1) qy1 = cy;
                n++;
                dc[grid[ci]]++;
                if (cx > 0 && !seen[ci - 1] && grid[ci - 1]) { seen[ci - 1] = 1; stack.push(ci - 1); }
                if (cx < COLS - 1 && !seen[ci + 1] && grid[ci + 1]) { seen[ci + 1] = 1; stack.push(ci + 1); }
                if (cy > 0 && !seen[ci - COLS] && grid[ci - COLS]) { seen[ci - COLS] = 1; stack.push(ci - COLS); }
                if (cy < ROWS - 1 && !seen[ci + COLS] && grid[ci + COLS]) { seen[ci + COLS] = 1; stack.push(ci + COLS); }
              }
              if (n >= 2) {
                let dom = 0, domN = 0;
                for (let c = 1; c < 6; c++) { if (dc[c] > domN) { domN = dc[c]; dom = c; } }
                const bw = qx1 - qx0 + 1, bh = qy1 - qy0 + 1;
                blobs.push({
                  box: { xMin: qx0 / COLS, yMin: qy0 / ROWS, xMax: (qx1 + 1) / COLS, yMax: (qy1 + 1) / ROWS },
                  dom, ratio: n / (bw * bh),
                });
              }
            }
            out.seg = { cols: COLS, rows: ROWS, grid, blobs };
            try { if (mask.close) mask.close(); } catch (e5) {}
          }
        } catch (e6) {}
      }
      out.ms = performance.now() - t0;
      try { if (m.bitmap && m.bitmap.close) m.bitmap.close(); } catch (e7) {}
      postMessage(out);
    } catch (err) {
      try { if (m.bitmap && m.bitmap.close) m.bitmap.close(); } catch (e8) {}
      postMessage({ type: "result", id: m.id, ts: m.ts, roi: m.roi || null, poses: [], hands: [], seg: null, ms: -1 });
    }
    return;
  }
  if (m.type === "destroy") {
    try { if (pose && pose.close) pose.close(); } catch (e9) {}
    try { if (hand && hand.close) hand.close(); } catch (e10) {}
    try { if (seg && seg.close) seg.close(); } catch (e11) {}
    pose = null; hand = null; seg = null;
    postMessage({ type: "destroyed" });
  }
};
`;
}

export interface DetectOut {
  id: number;
  poses: HitZones[];
  hands: number[][][];
  seg: SegResult | null;
  ms: number;
  ts: number;
  roi: Roi | null;
}

type DetectJob =
  | { kind: "bitmap"; bitmap: ImageBitmap; ts: number; tasks: DetectTasks; roi: Roi | null; rot: number }
  | { kind: "canvas"; canvas: HTMLCanvasElement; ts: number; rot: number };

/** घुमाए गए (सीधे) frame के coords → असली frame के coords। */
function unrotate(u: number, v: number, rot: number): [number, number] {
  return rot === 90 ? [1 - v, u] : rot === -90 ? [v, 1 - u] : [u, v];
}

function unrotateSeg(seg: SegResult, rot: number): SegResult {
  const C = seg.cols, R = seg.rows;
  const grid = new Uint8Array(C * R);
  for (let j = 0; j < C; j++) {
    for (let i = 0; i < R; i++) {
      const u = rot === 90 ? j : C - 1 - j;
      const v = rot === 90 ? R - 1 - i : i;
      grid[j * R + i] = seg.grid[v * C + u];
    }
  }
  const blobs = seg.blobs.map((b) => {
    const [ax, ay] = unrotate(b.box.xMin, b.box.yMin, rot);
    const [bx, by] = unrotate(b.box.xMax, b.box.yMax, rot);
    return { ...b, box: { xMin: Math.min(ax, bx), yMin: Math.min(ay, by), xMax: Math.max(ax, bx), yMax: Math.max(ay, by) } };
  });
  return { cols: R, rows: C, grid, blobs };
}

class PoseEngine {
  mode: "worker" | "main" | "none" = "none";
  delegate = "";
  hasHand = false;
  hasSeg = false;
  lastDetectMs = 0;
  busySince = 0;
  private worker: Worker | null = null;
  private landmarker: PoseLandmarker | null = null;
  private busy = false;
  private reqId = 0;
  private pendingRot = 0;
  private pendingCb: ((r: DetectOut | null) => void) | null = null;
  private initPromise: Promise<"worker" | "main"> | null = null;

  get ready() {
    return this.mode !== "none" && (this.worker !== null || this.landmarker !== null);
  }

  get isBusy() {
    return this.busy;
  }

  /** Stuck request cancel — worker late जवाब दे तो drop हो जाएगा। */
  cancelStuck() {
    this.busy = false;
    this.pendingCb = null;
  }

  async init(onProgress?: (p: number) => void): Promise<"worker" | "main"> {
    if (this.ready) return this.mode as "worker" | "main";
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      try {
        const info = await this.initWorker(onProgress);
        this.mode = "worker";
        this.delegate = info.delegate;
        this.hasHand = info.hand;
        this.hasSeg = info.seg;
        onProgress?.(1);
        return "worker" as const;
      } catch {
        this.killWorker();
      }
      onProgress?.(0.15);
      const vision = await FilesetResolver.forVisionTasks(WASM_URL);
      onProgress?.(0.55);
      this.landmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: poseUrl(), delegate: "GPU" },
        runningMode: "VIDEO",
        numPoses: 2,
        minPoseDetectionConfidence: 0.4,
        minPosePresenceConfidence: 0.4,
        minTrackingConfidence: 0.5,
      });
      this.mode = "main";
      this.delegate = "GPU-main";
      this.hasHand = false;
      this.hasSeg = false;
      onProgress?.(1);
      return "main" as const;
    })();
    try {
      return await this.initPromise;
    } catch (e) {
      this.initPromise = null;
      throw e;
    }
  }

  private initWorker(onProgress?: (p: number) => void): Promise<{ delegate: string; hand: boolean; seg: boolean }> {
    return new Promise((resolve, reject) => {
      try {
        if (typeof Worker === "undefined") {
          reject(new Error("NO_WORKER"));
          return;
        }
        const blob = new Blob([buildWorkerSource()], { type: "text/javascript" });
        const url = URL.createObjectURL(blob);
        const w = new Worker(url, { type: "module" });
        this.worker = w;
        const to = window.setTimeout(() => {
          try { w.terminate(); } catch { /* ignore */ }
          try { URL.revokeObjectURL(url); } catch { /* ignore */ }
          if (this.worker === w) this.worker = null;
          reject(new Error("WORKER_TIMEOUT"));
        }, 45000);
        w.onmessage = (e) => {
          const m = e.data;
          if (!m) return;
          if (m.type === "progress") onProgress?.(Number(m.p) || 0);
          else if (m.type === "ready") {
            clearTimeout(to);
            try { URL.revokeObjectURL(url); } catch { /* ignore */ }
            w.onmessage = (ev) => this.onWorkerMsg(ev.data);
            w.onerror = () => { this.killWorker(); };
            resolve({ delegate: String(m.delegate || "GPU"), hand: !!m.hand, seg: !!m.seg });
          } else if (m.type === "error") {
            clearTimeout(to);
            try { w.terminate(); } catch { /* ignore */ }
            try { URL.revokeObjectURL(url); } catch { /* ignore */ }
            if (this.worker === w) this.worker = null;
            reject(new Error("WORKER_INIT: " + m.message));
          }
        };
        w.onerror = () => {
          clearTimeout(to);
          try { w.terminate(); } catch { /* ignore */ }
          try { URL.revokeObjectURL(url); } catch { /* ignore */ }
          if (this.worker === w) this.worker = null;
          reject(new Error("WORKER_SPAWN_FAIL"));
        };
        w.postMessage({ type: "init", low: lowMode() });
      } catch {
        reject(new Error("WORKER_SPAWN_FAIL"));
      }
    });
  }

  private onWorkerMsg(m: {
    type: string; id: number; ts: number; roi: Roi | null;
    poses: number[][][]; hands: number[][][];
    seg: { cols: number; rows: number; grid: Uint8Array; blobs: SegBlob[] } | null;
    ms: number;
  }) {
    if (!m || m.type !== "result") return;
    const cb = this.pendingCb;
    this.pendingCb = null;
    this.busy = false;
    if (!cb) return;
    if (m.ms < 0) {
      this.lastDetectMs = 0;
      cb(null);
      return;
    }
    this.lastDetectMs = m.ms;
    const roi = m.roi || null;
    const rot = this.pendingRot;
    // rotation हटाओ, फिर crop-space → full-frame (in place)
    const fix = (pt: number[]) => {
      let [x, y] = unrotate(pt[0], pt[1], rot);
      if (roi) { x = roi.x + x * roi.w; y = roi.y + y * roi.h; }
      pt[0] = x; pt[1] = y;
    };
    if (rot || roi) {
      for (const p of m.poses || []) p.forEach(fix);
      for (const h of m.hands || []) h.forEach(fix);
    }
    const seg = m.seg && rot ? unrotateSeg(m.seg, rot) : m.seg;
    const zones: HitZones[] = [];
    for (const p of m.poses || []) {
      const z = zonesFromArray(p);
      if (z) zones.push(z);
    }
    cb({ id: m.id, poses: zones, hands: m.hands || [], seg: seg || null, ms: m.ms, ts: m.ts, roi });
  }

  /**
   * Detection request — busy हो तो false (frame drop करो)।
   * Worker mode: bitmap transfer + tasks; main mode: 320px canvas (pose only)।
   */
  requestDetect(job: DetectJob, cb: (r: DetectOut | null) => void): boolean {
    if (!this.ready || this.busy) return false;
    if (this.mode === "worker" && this.worker && job.kind === "bitmap") {
      this.busy = true;
      this.busySince = performance.now();
      this.pendingCb = cb;
      this.pendingRot = job.rot;
      this.reqId += 1;
      try {
        this.worker.postMessage(
          { type: "detect", bitmap: job.bitmap, ts: job.ts, id: this.reqId, roi: job.roi, tasks: job.tasks },
          [job.bitmap]
        );
      } catch {
        this.busy = false;
        this.pendingCb = null;
        return false;
      }
      return true;
    }
    if (this.mode === "main" && this.landmarker && job.kind === "canvas") {
      this.busy = true;
      this.busySince = performance.now();
      let out: DetectOut | null = null;
      try {
        const t0 = performance.now();
        const res = this.landmarker.detectForVideo(job.canvas, job.ts);
        const ms = performance.now() - t0;
        this.lastDetectMs = ms;
        const zones: HitZones[] = [];
        const list = res.landmarks || [];
        for (let i = 0; i < list.length && i < 2; i++) {
          const arr = list[i];
          const plain: number[][] = new Array(arr.length);
          for (let j = 0; j < arr.length; j++) {
            const p = arr[j] as { x: number; y: number; visibility?: number };
            const [ux, uy] = unrotate(p.x, p.y, job.rot);
            plain[j] = [ux, uy, p.visibility === undefined ? 1 : p.visibility];
          }
          const z = zonesFromArray(plain);
          if (z) zones.push(z);
        }
        this.reqId += 1;
        out = { id: this.reqId, poses: zones, hands: [], seg: null, ms, ts: job.ts, roi: null };
      } catch {
        out = null;
      }
      const cbRef = cb;
      const outRef = out;
      window.setTimeout(() => {
        this.busy = false;
        cbRef(outRef);
      }, 0);
      return true;
    }
    return false;
  }

  private killWorker() {
    try {
      this.worker?.postMessage({ type: "destroy" });
    } catch { /* ignore */ }
    try { this.worker?.terminate(); } catch { /* ignore */ }
    this.worker = null;
    if (this.mode === "worker") this.mode = "none";
    this.busy = false;
    this.pendingCb = null;
  }

  destroy() {
    this.killWorker();
    try { this.landmarker?.close(); } catch { /* ignore */ }
    this.landmarker = null;
    this.mode = "none";
    this.hasHand = false;
    this.hasSeg = false;
    this.initPromise = null;
  }
}

export const poseEngine = new PoseEngine();
