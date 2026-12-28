// HSV color utilities + garment calibration (shirt/pant/shoes) + blob tracking + motion.
// Multi-view scan: samples के 3 temporal हिस्से (सामने/पीछे/बगल) → 3 hue centers।

export interface HSV {
  h: number; // 0-360
  s: number; // 0-1
  v: number; // 0-1
}

export interface CalibratedColor {
  name: "red" | "blue";
  hCenter: number;
  hRange: number; // +/- degrees
  sMin: number;
  vMin: number;
  quality: number; // 0-1
  samples: number;
  altCenters?: number[]; // multi-view hue centers (सामने/पीछे/बगल)
}

export type GarmentKind = "shirt" | "pants" | "shoes";

export interface GarmentProfile extends CalibratedColor {
  garment: GarmentKind;
}

export function rgbToHsv(r: number, g: number, b: number): HSV {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

export function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function circularMean(hues: number[]): number {
  let x = 0, y = 0;
  for (const h of hues) {
    const rad = (h * Math.PI) / 180;
    x += Math.cos(rad);
    y += Math.sin(rad);
  }
  let m = (Math.atan2(y, x) * 180) / Math.PI;
  if (m < 0) m += 360;
  return m;
}

/** Default profiles (scan skip करने पर)। */
export function defaultProfile(name: "red" | "blue"): CalibratedColor {
  if (name === "red") {
    return { name: "red", hCenter: 4, hRange: 16, sMin: 0.45, vMin: 0.25, quality: 0.6, samples: 0 };
  }
  return { name: "blue", hCenter: 218, hRange: 24, sMin: 0.4, vMin: 0.22, quality: 0.6, samples: 0 };
}

/** Samples के 3 temporal हिस्सों से 3 hue centers (सामने/पीछे/बगल घुमाकर scan)। */
export function centersFromSamples(samples: HSV[]): { center: number; alt: number[] } {
  const good = samples.filter((s) => s.s > 0.3 && s.v > 0.18);
  if (good.length < 6) return { center: 0, alt: [] };
  const third = Math.floor(good.length / 3);
  const parts = [good.slice(0, third), good.slice(third, third * 2), good.slice(third * 2)];
  const centers = parts
    .filter((p) => p.length >= 2)
    .map((p) => circularMean(p.map((s) => s.h)));
  if (centers.length === 0) return { center: circularMean(good.map((s) => s.h)), alt: [] };
  const all = circularMean(good.map((s) => s.h));
  // मुख्य center + उससे 12°+ दूर वाले अलग views
  const alt = centers.filter((c) => hueDistance(c, all) > 12).slice(0, 2);
  return { center: all, alt };
}

/** Single-color calibration (legacy/simple) — multi-view centers सहित। */
export function calibrateFromSamples(name: "red" | "blue", samples: HSV[]): CalibratedColor {
  const good = samples.filter((s) => s.s > 0.3 && s.v > 0.18);
  if (good.length < 8) return defaultProfile(name);
  const { center, alt } = centersFromSamples(good);
  const hues = good.map((s) => s.h);
  const dists = hues.map((h) => hueDistance(h, center)).sort((a, b) => a - b);
  const p90 = dists[Math.floor(dists.length * 0.9)] ?? 18;
  const hRange = Math.min(38, Math.max(12, p90 + 8));
  const avgS = good.reduce((a, s) => a + s.s, 0) / good.length;
  const avgV = good.reduce((a, s) => a + s.v, 0) / good.length;
  const quality = Math.min(1, good.length / 60) * (0.55 + Math.min(0.45, avgS * 0.6));
  return {
    name,
    hCenter: center,
    hRange,
    sMin: Math.max(0.3, avgS * 0.45),
    vMin: Math.max(0.15, avgV * 0.4),
    quality,
    samples: good.length,
    altCenters: alt,
  };
}

/** Garment (shirt/pant/shoes) calibration — नाम hue से auto-guess। */
export function calibrateGarment(garment: GarmentKind, samples: HSV[]): GarmentProfile | null {
  const good = samples.filter((s) => s.s > 0.25 && s.v > 0.15);
  if (good.length < 8) return null;
  const { center, alt } = centersFromSamples(good);
  const hues = good.map((s) => s.h);
  const dists = hues.map((h) => hueDistance(h, center)).sort((a, b) => a - b);
  const p90 = dists[Math.floor(dists.length * 0.9)] ?? 18;
  const avgS = good.reduce((a, s) => a + s.s, 0) / good.length;
  const avgV = good.reduce((a, s) => a + s.v, 0) / good.length;
  const name: "red" | "blue" =
    center < 18 || center > 340 ? "red" : center >= 195 && center <= 255 ? "blue" : avgS > 0.4 ? "red" : "blue";
  return {
    garment,
    name,
    hCenter: center,
    hRange: Math.min(38, Math.max(12, p90 + 8)),
    sMin: Math.max(0.25, avgS * 0.45),
    vMin: Math.max(0.12, avgV * 0.4),
    quality: Math.min(1, good.length / 45) * (0.55 + Math.min(0.45, avgS * 0.6)),
    samples: good.length,
    altCenters: alt,
  };
}

/**
 * अंधेरे/तेज़ रोशनी के हिसाब से profile adjust (base mutate नहीं होता)।
 * avgLuma: 0..255 (80x45 frame का औसत)।
 */
export function adaptProfileToLight(base: CalibratedColor, avgLuma: number): CalibratedColor {
  if (avgLuma < 70) {
    // अंधेरा: गहरे रंग भी पकड़ो
    return { ...base, sMin: base.sMin * 0.75, vMin: base.vMin * 0.45, hRange: Math.min(45, base.hRange + 6) };
  }
  if (avgLuma > 175) {
    // तेज़ रोशनी: धुले रंग सहो, range थोड़ी चौड़ी
    return { ...base, sMin: Math.max(0.2, base.sMin * 0.85), vMin: Math.min(0.9, base.vMin * 1.25), hRange: Math.min(45, base.hRange + 4) };
  }
  return base;
}

/** Pixel match — मुख्य + alternate (multi-view) centers में से कोई एक। */
export function pixelMatches(h: number, s: number, v: number, cal: CalibratedColor): boolean {
  if (s < cal.sMin || v < cal.vMin) return false;
  if (hueDistance(h, cal.hCenter) <= cal.hRange) return true;
  const alt = cal.altCenters;
  if (alt) {
    for (let i = 0; i < alt.length; i++) {
      if (hueDistance(h, alt[i]) <= cal.hRange) return true;
    }
  }
  return false;
}

export interface ColorPresence {
  ratio: number;
  count: number;
  cx: number;
  cy: number;
  found: boolean;
}

/** Normalized box के अंदर calibrated color scan। */
export function detectColorInBox(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  box: { xMin: number; yMin: number; xMax: number; yMax: number },
  cal: CalibratedColor,
  step = 2
): ColorPresence {
  const x0 = Math.max(0, Math.floor(box.xMin * w));
  const x1 = Math.min(w - 1, Math.ceil(box.xMax * w));
  const y0 = Math.max(0, Math.floor(box.yMin * h));
  const y1 = Math.min(h - 1, Math.ceil(box.yMax * h));
  let count = 0;
  let total = 0;
  let sx = 0;
  let sy = 0;
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const i = (y * w + x) * 4;
      total++;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      if (pixelMatches(hsv.h, hsv.s, hsv.v, cal)) {
        count++;
        sx += x;
        sy += y;
      }
    }
  }
  if (total === 0) return { ratio: 0, count: 0, cx: 0.5, cy: 0.5, found: false };
  const ratio = count / total;
  return {
    ratio,
    count,
    cx: count > 0 ? sx / count / w : 0.5,
    cy: count > 0 ? sy / count / h : 0.5,
    found: ratio > 0.015 && count >= 6,
  };
}

export interface ColorBlob {
  box: { xMin: number; yMin: number; xMax: number; yMax: number };
  garment: number; // profiles index
  ratio: number;
  count: number;
}

/** पूरे frame में garment रंगों के blobs (connected components, coarse grid)। */
export function findColorBlobs(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  profiles: CalibratedColor[],
  step = 3,
  maxBlobs = 8
): ColorBlob[] {
  if (profiles.length === 0) return [];
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const grid = new Int8Array(gw * gh).fill(-1);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x = Math.min(w - 1, gx * step);
      const y = Math.min(h - 1, gy * step);
      const i = (y * w + x) * 4;
      const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
      for (let p = 0; p < profiles.length; p++) {
        if (pixelMatches(hsv.h, hsv.s, hsv.v, profiles[p])) {
          grid[gy * gw + gx] = p;
          break;
        }
      }
    }
  }
  const seen = new Uint8Array(gw * gh);
  const out: ColorBlob[] = [];
  const stack: number[] = [];
  for (let i = 0; i < gw * gh && out.length < maxBlobs; i++) {
    if (seen[i] || grid[i] < 0) continue;
    const prof = grid[i];
    let x0 = 99, y0 = 99, x1 = -1, y1 = -1, n = 0;
    stack.length = 0;
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const ci = stack.pop()!;
      const cx = ci % gw;
      const cy = (ci / gw) | 0;
      if (cx < x0) x0 = cx;
      if (cy < y0) y0 = cy;
      if (cx > x1) x1 = cx;
      if (cy > y1) y1 = cy;
      n++;
      if (cx > 0 && !seen[ci - 1] && grid[ci - 1] === prof) { seen[ci - 1] = 1; stack.push(ci - 1); }
      if (cx < gw - 1 && !seen[ci + 1] && grid[ci + 1] === prof) { seen[ci + 1] = 1; stack.push(ci + 1); }
      if (cy > 0 && !seen[ci - gw] && grid[ci - gw] === prof) { seen[ci - gw] = 1; stack.push(ci - gw); }
      if (cy < gh - 1 && !seen[ci + gw] && grid[ci + gw] === prof) { seen[ci + gw] = 1; stack.push(ci + gw); }
    }
    if (n >= 3) {
      const bw = x1 - x0 + 1;
      const bh = y1 - y0 + 1;
      out.push({
        box: { xMin: (x0 * step) / w, yMin: (y0 * step) / h, xMax: Math.min(1, ((x1 + 1) * step) / w), yMax: Math.min(1, ((y1 + 1) * step) / h) },
        garment: prof,
        ratio: n / (bw * bh),
        count: n,
      });
    }
  }
  return out;
}

/** Sample average HSV of center rectangle (calibration UI)। */
export function sampleCenter(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  fracW = 0.3,
  fracH = 0.3
): { hsv: HSV; rgb: { r: number; g: number; b: number } } {
  const x0 = Math.floor(w * (0.5 - fracW / 2));
  const x1 = Math.ceil(w * (0.5 + fracW / 2));
  const y0 = Math.floor(h * (0.5 - fracH / 2));
  const y1 = Math.ceil(h * (0.5 + fracH / 2));
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      const i = (y * w + x) * 4;
      r += data[i]; g += data[i + 1]; b += data[i + 2];
      n++;
    }
  }
  r = Math.round(r / Math.max(1, n));
  g = Math.round(g / Math.max(1, n));
  b = Math.round(b / Math.max(1, n));
  return { hsv: rgbToHsv(r, g, b), rgb: { r, g, b } };
}

export function guessColorName(h: number, s: number): string {
  if (s < 0.3) return "फीका / कम रंग";
  if (h < 18 || h > 340) return "लाल जैसा";
  if (h >= 195 && h <= 255) return "नीला जैसा";
  if (h >= 18 && h < 70) return "पीला/नारंगी";
  if (h >= 70 && h < 170) return "हरा";
  return "अन्य रंग";
}

// ---------- Motion (frame differencing, 80x45 luma) ----------
export function lumaFromImageData(data: Uint8ClampedArray, out: Uint8Array) {
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    out[i] = (data[j] * 3 + data[j + 1] * 6 + data[j + 2]) / 10;
  }
}

/** Box में बदले pixels का ratio (0..1) — हलचल का सबूत। */
export function motionRatio(
  prev: Uint8Array,
  data: Uint8ClampedArray,
  w: number,
  h: number,
  box: { xMin: number; yMin: number; xMax: number; yMax: number },
  thresh = 26
): number {
  const x0 = Math.max(0, Math.floor(box.xMin * w));
  const x1 = Math.min(w - 1, Math.ceil(box.xMax * w));
  const y0 = Math.max(0, Math.floor(box.yMin * h));
  const y1 = Math.min(h - 1, Math.ceil(box.yMax * h));
  let changed = 0;
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * w + x;
      const j = i * 4;
      const l = (data[j] * 3 + data[j + 1] * 6 + data[j + 2]) / 10;
      const d = l > prev[i] ? l - prev[i] : prev[i] - l;
      if (d > thresh) changed++;
      total++;
    }
  }
  return total === 0 ? 0 : changed / total;
}

/** Segmenter human-grid में box का human ratio। */
export function segRatioInBox(
  grid: Uint8Array,
  cols: number,
  rows: number,
  box: { xMin: number; yMin: number; xMax: number; yMax: number }
): number {
  const x0 = Math.max(0, Math.floor(box.xMin * cols));
  const x1 = Math.min(cols - 1, Math.ceil(box.xMax * cols));
  const y0 = Math.max(0, Math.floor(box.yMin * rows));
  const y1 = Math.min(rows - 1, Math.ceil(box.yMax * rows));
  let human = 0;
  let total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      total++;
      if (grid[y * cols + x] > 0) human++;
    }
  }
  return total === 0 ? 0 : human / total;
}
