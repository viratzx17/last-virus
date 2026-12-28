// गोली की जाँच: crosshair का point इंसान के शरीर (skeleton) पर है या नहीं।
// बड़े rectangle की जगह head circle + torso + हाथ-पैर की पतली पट्टियाँ।
import type { HitZones, ZoneBox } from "./poseEngine";

export type HitZone = "head" | "chest" | "limb";

const VIS = 0.3;
const ARMS: [number, number][] = [[11, 13], [13, 15], [15, 19], [15, 17], [15, 21], [12, 14], [14, 16], [16, 20], [16, 18], [16, 22]];
const LEGS: [number, number][] = [[23, 25], [25, 27], [27, 31], [27, 29], [24, 26], [26, 28], [28, 32], [28, 30]];

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}

function inPolygon(px: number, py: number, p: number[]): boolean {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if (p[i + 1] > py !== p[j + 1] > py &&
      px < ((p[j] - p[i]) * (py - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  }
  return inside;
}

function inBox(b: ZoneBox, x: number, y: number, shrink = 0): boolean {
  const sx = (b.xMax - b.xMin) * shrink, sy = (b.yMax - b.yMin) * shrink;
  return b.xMax > b.xMin && x >= b.xMin + sx && x <= b.xMax - sx && y >= b.yMin + sy && y <= b.yMax - sy;
}

/**
 * x,y = frame में 0..1; aspect = frame width/height; tol = छूट (height units)।
 * लौटाता है कौन सा हिस्सा लगा, या null (गोली इंसान पर नहीं)।
 */
export function hitTest(z: HitZones, x: number, y: number, aspect: number, tol: number): HitZone | null {
  const p = z.pts;
  if (!p) {
    // robot या partial (सिर्फ़ हाथ / हिस्सा)
    if (inBox(z.head, x, y)) return "head";
    if (inBox(z.chest, x, y, 0.08)) return "chest";
    if (inBox(z.armL, x, y, 0.1) || inBox(z.armR, x, y, 0.1) || inBox(z.legL, x, y) || inBox(z.legR, x, y)) return "limb";
    return null;
  }
  const px = x * aspect;
  const X = (i: number) => p[i * 3] * aspect;
  const Y = (i: number) => p[i * 3 + 1];
  const ok = (i: number) => p[i * 3 + 2] > VIS;
  const dist = (a: number, b: number) => Math.hypot(X(a) - X(b), Y(a) - Y(b));

  const shoulders = ok(11) && ok(12) ? dist(11, 12) : 0;
  const torso = ok(11) && ok(23) ? dist(11, 23) : ok(12) && ok(24) ? dist(12, 24) : 0;
  const ears = ok(7) && ok(8) ? dist(7, 8) : 0;
  // शरीर का size (बगल से खड़े इंसान के लिए भी)
  const s = Math.max(shoulders, torso * 0.6, ears * 2.2, 0.03);

  // head
  let hx = 0, hy = 0, n = 0;
  for (const i of [0, 7, 8]) if (ok(i)) { hx += X(i); hy += Y(i); n++; }
  if (n && Math.hypot(px - hx / n, y - hy / n) <= Math.max(ears * 0.75, s * 0.3) + tol) return "head";

  // torso
  if (ok(11) && ok(12)) {
    const hipL: [number, number] = ok(23) ? [X(23), Y(23)] : [X(11), Y(11) + s * 1.3];
    const hipR: [number, number] = ok(24) ? [X(24), Y(24)] : [X(12), Y(12) + s * 1.3];
    const poly = [X(11), Y(11), X(12), Y(12), hipR[0], hipR[1], hipL[0], hipL[1]];
    if (inPolygon(px, y, poly)) return "chest";
    for (let i = 0; i < 8; i += 2) {
      const j = (i + 2) % 8;
      if (segDist(px, y, poly[i], poly[i + 1], poly[j], poly[j + 1]) <= s * 0.12 + tol) return "chest";
    }
  }
  for (const [a, b] of ARMS) {
    if (ok(a) && ok(b) && segDist(px, y, X(a), Y(a), X(b), Y(b)) <= s * 0.14 + tol) return "limb";
  }
  for (const [a, b] of LEGS) {
    if (ok(a) && ok(b) && segDist(px, y, X(a), Y(a), X(b), Y(b)) <= s * 0.19 + tol) return "limb";
  }
  return null;
}
