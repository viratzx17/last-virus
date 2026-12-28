// Target tracking: हर human/robot/partial का अलग HP, smoothing, velocity
// prediction, evidence (pose/hand/seg/motion/color), lost-target memory।

import type { HitZones, ZoneBox } from "./poseEngine";

export interface RobotState {
  x: number; y: number;
  vx: number; vy: number;
  r: number;
  name: string;
  hue: number;
}

export type TargetSource = "pose" | "hand" | "seg" | "mixed" | "robot";

export interface TrackedTarget {
  id: number;
  kind: "human" | "robot";
  name: string;
  hp: number;
  maxHp: number;
  dispHp: number; // smooth घटता display HP (render में lerp)
  alive: boolean;
  visible: boolean;
  lastSeen: number;
  z: HitZones;
  robot: RobotState | null;
  fireAcc: number;
  muzzleT: number;
  eliminatedAt: number;
  vx: number;
  vy: number;
  colorOk: boolean;
  colorAt: number;
  // partial recognition (छुपा enemy — सिर्फ़ हाथ/हिस्सा दिखे)
  partial: boolean;
  source: TargetSource;
  confirmed: boolean; // fire की इजाज़त (evidence rule से)
  evPose: boolean;
  evHand: boolean;
  evSeg: boolean;
  evMotion: boolean;
  evColor: boolean;
  evAt: number;
  lostAt: number; // कब से invisible (crop/zoom search के लिए)
  lastPX: number; // आखिरी दिखी position
  lastPY: number;
  confidence: number; // 0..1 fused (pose+seg+color+motion)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpBox(a: ZoneBox, b: ZoneBox, t: number): ZoneBox {
  return {
    xMin: lerp(a.xMin, b.xMin, t),
    yMin: lerp(a.yMin, b.yMin, t),
    xMax: lerp(a.xMax, b.xMax, t),
    yMax: lerp(a.yMax, b.yMax, t),
  };
}

function smoothZones(prev: HitZones, next: HitZones, t: number): HitZones {
  return {
    found: true,
    full: lerpBox(prev.full, next.full, t),
    head: lerpBox(prev.head, next.head, t),
    chest: lerpBox(prev.chest, next.chest, t),
    armL: lerpBox(prev.armL, next.armL, t),
    armR: lerpBox(prev.armR, next.armR, t),
    legL: lerpBox(prev.legL, next.legL, t),
    legR: lerpBox(prev.legR, next.legR, t),
    centerX: lerp(prev.centerX, next.centerX, t),
    centerY: lerp(prev.centerY, next.centerY, t),
    chestCX: lerp(prev.chestCX, next.chestCX, t),
    chestCY: lerp(prev.chestCY, next.chestCY, t),
    headCX: lerp(prev.headCX, next.headCX, t),
    headCY: lerp(prev.headCY, next.headCY, t),
    visibility: next.visibility,
    pts: next.pts && prev.pts
      ? next.pts.map((v, i) => (i % 3 === 2 ? v : lerp(prev.pts![i], v, t)))
      : next.pts,
  };
}

const ZERO_BOX: ZoneBox = { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };

/** Partial (hand/seg-only) box से synthetic zones — damage mapping के लिए। */
export function zonesForPartial(box: ZoneBox, kind: "hand" | "seg", dom: number): HitZones {
  const cx = (box.xMin + box.xMax) / 2;
  const cy = (box.yMin + box.yMax) / 2;
  // hand → limb(6); seg hair/face → head(20); seg skin/clothes → chest(10)
  const isHead = kind === "seg" && (dom === 1 || dom === 3);
  const isLimb = kind === "hand";
  const head = isHead ? box : ZERO_BOX;
  const chest = !isHead && !isLimb ? box : ZERO_BOX;
  const limb = isLimb ? box : ZERO_BOX;
  return {
    found: true, full: box, head, chest,
    armL: limb, armR: ZERO_BOX, legL: ZERO_BOX, legR: ZERO_BOX,
    centerX: cx, centerY: cy,
    chestCX: cx, chestCY: cy,
    headCX: cx, headCY: box.yMin + (box.yMax - box.yMin) * 0.2,
    visibility: 0.7,
  };
}

const ROBOT_NAMES = ["R-7 🤖", "VEX-9 🤖", "BOLT-3 🤖"];

/** Robot की screen position से synthetic hit zones। */
export function robotZones(r: RobotState): HitZones {
  const rx = r.r * 0.75;
  const ry = r.r;
  const headR = r.r * 0.52;
  const headY = r.y - r.r * 1.5;
  const full: ZoneBox = { xMin: r.x - rx * 1.15, yMin: headY - headR, xMax: r.x + rx * 1.15, yMax: r.y + ry };
  const head: ZoneBox = { xMin: r.x - headR, yMin: headY - headR, xMax: r.x + headR, yMax: headY + headR };
  const chest: ZoneBox = { xMin: r.x - rx, yMin: r.y - ry * 0.7, xMax: r.x + rx, yMax: r.y + ry * 0.5 };
  const armL: ZoneBox = { xMin: r.x - rx * 1.7, yMin: r.y - ry * 0.5, xMax: r.x - rx * 0.9, yMax: r.y + ry * 0.4 };
  const armR: ZoneBox = { xMin: r.x + rx * 0.9, yMin: r.y - ry * 0.5, xMax: r.x + rx * 1.7, yMax: r.y + ry * 0.4 };
  const legL: ZoneBox = { xMin: r.x - rx * 0.8, yMin: r.y + ry * 0.5, xMax: r.x - rx * 0.1, yMax: r.y + ry * 1.5 };
  const legR: ZoneBox = { xMin: r.x + rx * 0.1, yMin: r.y + ry * 0.5, xMax: r.x + rx * 0.8, yMax: r.y + ry * 1.5 };
  return {
    found: true, full, head, chest, armL, armR, legL, legR,
    centerX: r.x, centerY: r.y,
    chestCX: r.x, chestCY: r.y - ry * 0.1,
    headCX: r.x, headCY: headY,
    visibility: 1,
  };
}

function baseTarget(
  id: number, kind: "human" | "robot", name: string, z: HitZones,
  robot: RobotState | null, now: number
): TrackedTarget {
  return {
    id, kind, name,
    hp: 200, maxHp: 200, dispHp: 200,
    alive: true, visible: true, lastSeen: now,
    z, robot,
    fireAcc: 1 + Math.random(), muzzleT: 0, eliminatedAt: 0,
    vx: 0, vy: 0, colorOk: true, colorAt: 0,
    partial: false, source: kind === "robot" ? "robot" : "pose",
    confirmed: true,
    evPose: kind !== "robot", evHand: false, evSeg: false, evMotion: false, evColor: true,
    evAt: now,
    lostAt: 0, lastPX: z.centerX, lastPY: z.centerY,
    confidence: 0.5,
  };
}

export interface PartialItem {
  box: ZoneBox;
  kind: "hand" | "seg";
  dom: number; // seg dominant class (hand के लिए 0)
}

export class TargetTracker {
  list: TrackedTarget[] = [];
  private nextId = 1;

  reset() {
    this.list = [];
    this.nextId = 1;
  }

  matchFor(d: HitZones, exclude?: Set<number>): TrackedTarget | null {
    let best: TrackedTarget | null = null;
    let bestD = 0.3;
    for (const t of this.list) {
      if (t.kind !== "human") continue;
      if (exclude && exclude.has(t.id)) continue;
      const pcx = t.z.centerX + t.vx * 0.12;
      const pcy = t.z.centerY + t.vy * 0.12;
      const dx = (pcx - d.centerX) * 1.4;
      const dy = pcy - d.centerY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < bestD) { bestD = dist; best = t; }
    }
    return best;
  }

  getTarget(id: number): TrackedTarget | null {
    for (const t of this.list) if (t.id === id) return t;
    return null;
  }

  updateHumans(dets: HitZones[], now: number, smoothT = 0.5): { det: HitZones; id: number; isNew: boolean }[] {
    const matched = new Set<number>();
    const out: { det: HitZones; id: number; isNew: boolean }[] = [];
    for (const d of dets) {
      const best = this.matchFor(d, matched);
      if (best) {
        matched.add(best.id);
        const dt = Math.max(0.05, Math.min(0.5, (now - best.lastSeen) / 1000));
        const ivx = (d.centerX - best.z.centerX) / dt;
        const ivy = (d.centerY - best.z.centerY) / dt;
        best.vx += (Math.max(-1.5, Math.min(1.5, ivx)) - best.vx) * 0.4;
        best.vy += (Math.max(-1.5, Math.min(1.5, ivy)) - best.vy) * 0.4;
        best.z = smoothZones(best.z, d, smoothT);
        best.visible = true;
        best.lastSeen = now;
        best.lastPX = best.z.centerX;
        best.lastPY = best.z.centerY;
        best.partial = false;
        if (best.source !== "mixed") best.source = "pose";
        out.push({ det: d, id: best.id, isNew: false });
      } else {
        const id = this.nextId++;
        const t = baseTarget(id, "human", `Target ${id}`, d, null, now);
        this.list.push(t);
        out.push({ det: d, id, isNew: true });
      }
    }
    for (const t of this.list) {
      // एक-आध frame miss पर target गायब न हो (flicker नहीं)
      if (t.kind === "human" && !matched.has(t.id) && (t.partial || now - t.lastSeen > 350)) {
        if (t.visible && !t.partial) t.lostAt = now; // pose अभी खोया
        t.visible = false;
        t.vx *= 0.9;
        t.vy *= 0.9;
      }
    }
    this.list = this.list.filter((t) => t.kind === "robot" || t.alive || now - t.eliminatedAt < 12000 || now - t.lastSeen < 60000);
    return out;
  }

  /**
   * Partial recognition: hand/seg boxes जो किसी pose से overlap न करें।
   * मौजूदा target से मिलें तो उसी को update (mixed source), नहीं तो नया partial target।
   */
  updatePartials(items: PartialItem[], now: number, excludePoseBoxes: ZoneBox[]): TrackedTarget[] {
    const touched: TrackedTarget[] = [];
    const overlapsPose = (b: ZoneBox): boolean => {
      const cx = (b.xMin + b.xMax) / 2;
      const cy = (b.yMin + b.yMax) / 2;
      for (const p of excludePoseBoxes) {
        if (cx >= p.xMin - 0.02 && cx <= p.xMax + 0.02 && cy >= p.yMin - 0.02 && cy <= p.yMax + 0.02) return true;
      }
      return false;
    };
    for (const it of items) {
      if (overlapsPose(it.box)) continue;
      const cx = (it.box.xMin + it.box.xMax) / 2;
      const cy = (it.box.yMin + it.box.yMax) / 2;
      let best: TrackedTarget | null = null;
      let bestD = 0.22;
      for (const t of this.list) {
        if (t.kind !== "human" || !t.alive) continue;
        const dx = (t.z.centerX - cx) * 1.4;
        const dy = t.z.centerY - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < bestD) { bestD = dist; best = t; }
      }
      // अभी-अभी पूरा शरीर दिखा हो तो उसे छोटे टुकड़े से मत बदलो
      if (best && !best.partial && now - best.lastSeen < 350) continue;
      const z = zonesForPartial(it.box, it.kind, it.dom);
      if (best) {
        best.z = smoothZones(best.z, z, 0.45);
        best.visible = true;
        best.lastSeen = now;
        best.lastPX = best.z.centerX;
        best.lastPY = best.z.centerY;
        best.partial = true;
        best.source = "mixed";
        if (it.kind === "hand") best.evHand = true;
        else best.evSeg = true;
        best.evAt = now;
        touched.push(best);
      } else {
        const id = this.nextId++;
        const t = baseTarget(id, "human", it.kind === "hand" ? `Hand ${id}` : `Part ${id}`, z, null, now);
        t.partial = true;
        t.source = it.kind;
        t.evPose = false;
        if (it.kind === "hand") t.evHand = true;
        else t.evSeg = true;
        t.confirmed = false; // caller evidence rule से तय करेगा
        this.list.push(t);
        touched.push(t);
      }
    }
    return touched;
  }

  predictOffset(t: TrackedTarget, now: number, out: { dx: number; dy: number }) {
    if (t.kind === "robot" || !t.alive) { out.dx = 0; out.dy = 0; return; }
    let dt = (now - t.lastSeen) / 1000;
    if (dt < 0) dt = 0;
    if (dt > 0.4) dt = 0.4;
    let dx = t.vx * dt;
    let dy = t.vy * dt;
    if (dx > 0.12) dx = 0.12; else if (dx < -0.12) dx = -0.12;
    if (dy > 0.12) dy = 0.12; else if (dy < -0.12) dy = -0.12;
    out.dx = dx;
    out.dy = dy;
  }

  /** Crop/zoom search के लिए: हाल में खोए alive humans (नया खोया पहले)। */
  lostTargets(now: number, withinMs = 4000): TrackedTarget[] {
    const out: TrackedTarget[] = [];
    for (const t of this.list) {
      if (t.kind !== "human" || !t.alive || t.visible) continue;
      if (t.lostAt > 0 && now - t.lostAt < withinMs) out.push(t);
    }
    out.sort((a, b) => b.lostAt - a.lostAt);
    return out;
  }

  updateRobots(dt: number, count: number, now: number) {
    const robots = this.list.filter((t) => t.kind === "robot");
    for (let i = robots.length; i < count; i++) {
      const id = this.nextId++;
      const r: RobotState = {
        x: 0.25 + Math.random() * 0.5,
        y: 0.35 + Math.random() * 0.3,
        vx: (0.08 + Math.random() * 0.1) * (Math.random() < 0.5 ? -1 : 1),
        vy: (0.05 + Math.random() * 0.07) * (Math.random() < 0.5 ? -1 : 1),
        r: 0.085 + Math.random() * 0.03,
        name: ROBOT_NAMES[(id - 1) % ROBOT_NAMES.length],
        hue: [150, 200, 280][(id - 1) % 3],
      };
      const z = robotZones(r);
      const t = baseTarget(id, "robot", r.name, z, r, now);
      t.fireAcc = 1.5 + Math.random() * 2;
      this.list.push(t);
    }
    let extra = this.list.filter((t) => t.kind === "robot").length - count;
    if (extra > 0) {
      this.list = this.list.filter((t) => {
        if (t.kind === "robot" && extra > 0 && !t.alive) { extra--; return false; }
        return true;
      });
    }
    for (const t of this.list) {
      if (t.kind !== "robot" || !t.robot || !t.alive) continue;
      const r = t.robot;
      r.x += r.vx * dt;
      r.y += r.vy * dt;
      if (Math.random() < dt * 0.7) { r.vx *= -1; }
      if (Math.random() < dt * 0.5) { r.vy *= -1; }
      if (r.x < 0.14 || r.x > 0.86) { r.vx *= -1; r.x = Math.min(0.86, Math.max(0.14, r.x)); }
      if (r.y < 0.2 || r.y > 0.75) { r.vy *= -1; r.y = Math.min(0.75, Math.max(0.2, r.y)); }
      t.z = smoothZones(t.z, robotZones(r), Math.min(1, dt * 10));
      t.visible = true;
      t.lastSeen = now;
    }
  }

  nearestTo(px: number, py: number): { t: TrackedTarget; dist: number } | null {
    let best: TrackedTarget | null = null;
    let bestD = Infinity;
    for (const t of this.list) {
      if (!t.visible || !t.alive) continue;
      const dx = (t.z.centerX - px) * 1.4;
      const dy = t.z.centerY - py;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < bestD) { bestD = d; best = t; }
    }
    return best ? { t: best, dist: bestD } : null;
  }

  damage(id: number, dmg: number, now: number): { killed: boolean; hp: number } {
    const t = this.list.find((x) => x.id === id);
    if (!t || !t.alive) return { killed: false, hp: 0 };
    t.hp = Math.max(0, t.hp - dmg);
    if (t.hp <= 0) {
      t.alive = false;
      t.visible = false;
      t.eliminatedAt = now;
      return { killed: true, hp: 0 };
    }
    return { killed: false, hp: t.hp };
  }

  updateRespawns(now: number): TrackedTarget[] {
    const out: TrackedTarget[] = [];
    for (const t of this.list) {
      if (!t.alive && now - t.eliminatedAt > 6000) {
        t.alive = true;
        t.hp = t.maxHp;
        t.dispHp = t.maxHp;
        t.visible = t.kind === "robot";
        t.fireAcc = 2;
        out.push(t);
      }
    }
    return out;
  }

  aliveCount(): number {
    return this.list.filter((t) => t.alive).length;
  }

  visibleAlive(): TrackedTarget[] {
    return this.list.filter((t) => t.alive && t.visible);
  }
}
