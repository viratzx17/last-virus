// Enemy की पहचान: शर्ट, पैंट और चेहरे के रंग का histogram (pose landmarks से)।
import { rgbToHsv } from "./colorEngine";

export interface Sig { shirt: number[]; pants: number[] | null; face: number[] | null }

type P = [number, number];

function hist(img: ImageData, points: P[]): number[] | null {
  const h = new Array<number>(11).fill(0);
  let n = 0;
  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x >= 1 || y >= 1) continue;
    const i = (Math.floor(y * img.height) * img.width + Math.floor(x * img.width)) * 4;
    const c = rgbToHsv(img.data[i], img.data[i + 1], img.data[i + 2]);
    // 0 काला, 1 सलेटी, 2 सफ़ेद, 3-10 रंग
    const b = c.v < 0.22 ? 0 : c.s < 0.2 ? (c.v > 0.65 ? 2 : 1) : 3 + (Math.floor((c.h + 22.5) / 45) % 8);
    h[b]++;
    n++;
  }
  return n >= 12 ? h.map((v) => v / n) : null;
}

export function signatureOf(img: ImageData, pts: number[]): Sig | null {
  const ok = (i: number) => pts[i * 3 + 2] > 0.5;
  const at = (i: number): P => [pts[i * 3], pts[i * 3 + 1]];
  const mix = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  if (!ok(11) || !ok(12)) return null;
  const torso: P[] = [];
  if (ok(23) && ok(24)) {
    for (let u = 0.2; u <= 0.81; u += 0.1)
      for (let v = 0.15; v <= 0.86; v += 0.1) torso.push(mix(mix(at(11), at(12), u), mix(at(23), at(24), u), v));
  }
  const shirt = hist(img, torso);
  if (!shirt) return null;
  const legs: P[] = [];
  for (const [a, b] of [[23, 25], [24, 26], [25, 27], [26, 28]]) {
    if (ok(a) && ok(b)) for (let t = 0.2; t <= 0.85; t += 0.08) legs.push(mix(at(a), at(b), t));
  }
  const face: P[] = [];
  if (ok(0) && ok(7) && ok(8)) {
    const r = Math.abs(at(7)[0] - at(8)[0]) * 0.25;
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) face.push([at(0)[0] + (i * r) / 2, at(0)[1] + (j * r) / 2]);
  }
  return { shirt, pants: hist(img, legs), face: hist(img, face) };
}

const overlap = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.min(v, b[i]), 0);

/** 0..1 — दोनों में जो हिस्से दिख रहे हैं उन्हीं की तुलना। */
export function similarity(a: Sig, b: Sig): number {
  let s = overlap(a.shirt, b.shirt) * 0.65, w = 0.65;
  if (a.pants && b.pants) { s += overlap(a.pants, b.pants) * 0.25; w += 0.25; }
  if (a.face && b.face) { s += overlap(a.face, b.face) * 0.1; w += 0.1; }
  return s / w;
}

export function averageSig(list: Sig[]): Sig {
  const avg = (hs: (number[] | null)[]) => {
    const g = hs.filter((h): h is number[] => !!h);
    return g.length >= 4 ? g[0].map((_, i) => g.reduce((s, h) => s + h[i], 0) / g.length) : null;
  };
  return { shirt: avg(list.map((s) => s.shirt))!, pants: avg(list.map((s) => s.pants)), face: avg(list.map((s) => s.face)) };
}
