// Orientation manager — auto-rotate ON/OFF दोनों में landscape support।
// - resize / orientationchange / screen.orientation.change तीनों सुनता है
// - Auto-rotate बंद होने पर gravity sensor से landscape पहचानकर पूरी game
//   screen (video+gun+HUD) को CSS से ±90° घुमाता है — दोनों landscape sides
// - Overlay video के साथ एक ही rotated box में है, इसलिए detection boxes
//   अपने आप align रहते हैं (कोई match/HP reset नहीं, smooth CSS transition)

export type DisplayRot = 0 | 90 | -90;

export interface OrientState {
  rot: DisplayRot; // forced CSS rotation
  landscapeLayout: boolean; // true = landscape preset इस्तेमाल करो
  forced: boolean; // true = gravity से force किया (auto-rotate off)
  systemLandscape: boolean;
}

const GRAVITY_THRESH = 6; // m/s² — इससे ज़्यादा tilt = landscape
const STABLE_MS = 700; // इतनी देर stable रहे तभी switch (flap नहीं)

export class OrientationManager {
  private gx = 0;
  private gy = 0;
  private hasGravity = false;
  private systemLandscape = false;
  private gravitySide: 0 | 1 | -1 = 0; // committed
  private candidate: 0 | 1 | -1 = 0;
  private candidateSince = 0;
  private rot: DisplayRot = 0;
  private listeners = new Set<(s: OrientState) => void>();
  private started = false;

  private onSystem = () => {
    this.readSystem();
    this.recompute();
  };

  private onMotion = (e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity;
    if (!a) return;
    // iPhone/iPad gravity का चिन्ह Android से उल्टा देता है
    const sign = /iP(hone|ad|od)/.test(navigator.userAgent) ? -1 : 1;
    const x = (a.x ?? 0) * sign;
    const y = (a.y ?? 0) * sign;
    if (!this.hasGravity) {
      this.gx = x;
      this.gy = y;
      this.hasGravity = true;
      return;
    }
    // low-pass smoothing
    this.gx += (x - this.gx) * 0.2;
    this.gy += (y - this.gy) * 0.2;
    const ax = Math.abs(this.gx);
    const ay = Math.abs(this.gy);
    let side: 0 | 1 | -1 = 0;
    if (ax > GRAVITY_THRESH && ax > ay) {
      side = this.gx > 0 ? 1 : -1;
    }
    const now = performance.now();
    if (side !== this.candidate) {
      this.candidate = side;
      this.candidateSince = now;
      return;
    }
    if (side !== this.gravitySide && now - this.candidateSince >= STABLE_MS) {
      this.gravitySide = side;
      this.recompute();
    }
  };

  private readSystem() {
    try {
      if (window.matchMedia) {
        this.systemLandscape = window.matchMedia("(orientation: landscape)").matches;
        return;
      }
    } catch { /* ignore */ }
    try {
      this.systemLandscape = window.innerWidth > window.innerHeight;
    } catch {
      this.systemLandscape = false;
    }
  }

  private recompute() {
    let rot: DisplayRot = 0;
    if (!this.systemLandscape && this.gravitySide !== 0) {
      // auto-rotate off + phone आड़ा → force rotate
      // physics: gx>0 (top-left) → +90, gx<0 (top-right) → -90
      rot = this.gravitySide > 0 ? 90 : -90;
    }
    if (rot !== this.rot) {
      this.rot = rot;
      this.notify();
    } else {
      // landscapeLayout बदल सकता है (system rotate) बिना rot बदले
      this.notify();
    }
  }

  private notify() {
    const s = this.getState();
    for (const cb of this.listeners) {
      try { cb(s); } catch { /* ignore */ }
    }
  }

  getState(): OrientState {
    const landscapeLayout = this.systemLandscape || this.rot !== 0;
    return {
      rot: this.rot,
      landscapeLayout,
      forced: this.rot !== 0,
      systemLandscape: this.systemLandscape,
    };
  }

  onChange(cb: (s: OrientState) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.readSystem();
    try { window.addEventListener("resize", this.onSystem); } catch { /* ignore */ }
    try { window.addEventListener("orientationchange", this.onSystem); } catch { /* ignore */ }
    try {
      const so = window.screen?.orientation;
      if (so && typeof so.addEventListener === "function") {
        so.addEventListener("change", this.onSystem);
      }
    } catch { /* ignore */ }
    try {
      window.addEventListener("devicemotion", this.onMotion);
    } catch { /* ignore */ }
    this.recompute();
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    try { window.removeEventListener("resize", this.onSystem); } catch { /* ignore */ }
    try { window.removeEventListener("orientationchange", this.onSystem); } catch { /* ignore */ }
    try {
      const so = window.screen?.orientation;
      if (so && typeof so.removeEventListener === "function") {
        so.removeEventListener("change", this.onSystem);
      }
    } catch { /* ignore */ }
    try { window.removeEventListener("devicemotion", this.onMotion); } catch { /* ignore */ }
    this.listeners.clear();
  }
}
