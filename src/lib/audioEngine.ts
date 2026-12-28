// WebAudio SFX — layered gunshots: crack + bass thump + mechanical click +
// echo (shared convolver reverb) + shell landing tick। हर shot में pitch variation।
// assets/gunshot-{pistol,rifle,shotgun}.mp3 मिले तो वही बजेगी, वरना synthesized।

type GunName = "pistol" | "rifle" | "shotgun";

class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private wet: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastFire = 0;
  private enabled = true;
  private volume = 0.7;
  private reverbLight = false;
  private shotBufs: Partial<Record<GunName, AudioBuffer>> = {};
  private assetsTried = false;

  init() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? this.volume * 0.8 : 0;
      // dry path
      this.master.connect(this.ctx.destination);
      // echo path: shared convolver (एक बार बनता है — हर गोली पर कुछ नया नहीं)
      try {
        const verb = this.ctx.createConvolver();
        verb.buffer = this.makeImpulse(1.4, 2.8);
        this.wet = this.ctx.createGain();
        this.wet.gain.value = this.reverbLight ? 0 : 0.22;
        this.master.connect(verb);
        verb.connect(this.wet);
        this.wet.connect(this.ctx.destination);
      } catch { /* reverb unavailable — dry only */ }
      const len = this.ctx.sampleRate;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.loadAssets();
    } catch {
      // audio unavailable — game continues silent
    }
  }

  /** Low quality पर reverb हल्का/बंद (CPU बचाओ)। */
  setReverbLight(light: boolean) {
    this.reverbLight = light;
    if (this.wet && this.ctx) {
      this.wet.gain.setValueAtTime(light ? 0 : 0.22, this.ctx.currentTime);
    }
  }

  /** assets/ में mp3 हो तो load करो — fail हो तो synth ही बजेगा। */
  private loadAssets() {
    if (this.assetsTried || !this.ctx) return;
    this.assetsTried = true;
    const guns: GunName[] = ["pistol", "rifle", "shotgun"];
    for (const g of guns) {
      const url = `assets/gunshot-${g}.mp3`;
      fetch(url, { method: "GET" })
        .then((r) => {
          if (!r.ok) throw new Error("no asset");
          return r.arrayBuffer();
        })
        .then((ab) => this.ctx!.decodeAudioData(ab))
        .then((buf) => { this.shotBufs[g] = buf; })
        .catch(() => { /* कोई file नहीं — synthesized बजेगी */ });
    }
  }

  private makeImpulse(dur: number, decay: number): AudioBuffer {
    const rate = this.ctx!.sampleRate;
    const len = Math.floor(rate * dur);
    const buf = this.ctx!.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  setEnabled(b: boolean) {
    this.enabled = b;
    if (this.master && this.ctx) {
      this.master.gain.setValueAtTime(b ? this.volume * 0.8 : 0, this.ctx.currentTime);
    }
  }

  setVolume(v: number) {
    this.volume = Math.min(1, Math.max(0, v));
    if (this.master && this.ctx && this.enabled) {
      this.master.gain.setValueAtTime(this.volume * 0.8, this.ctx.currentTime);
    }
  }

  private now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  private noise(dur: number, filterFreq: number, gain: number, type: BiquadFilterType = "lowpass", when = 0, rate = 1) {
    if (!this.ctx || !this.master || !this.noiseBuf || !this.enabled) return;
    const t = this.now() + when;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    src.playbackRate.value = rate;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = filterFreq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.02);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = "square", slideTo?: number, when = 0, pv = 1) {
    if (!this.ctx || !this.master || !this.enabled) return;
    const t = this.now() + when;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq * pv, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo * pv), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** खोल गिरने की धातु-टिक (shot के ~0.7s बाद, हल्की)। */
  private shellTick(delay: number) {
    if (!this.ctx || !this.enabled) return;
    const pv = 0.9 + Math.random() * 0.25;
    this.tone(3200 * pv, 0.03, 0.06, "sine", 2400 * pv, delay);
    this.noise(0.025, 7000, 0.05, "highpass", delay + 0.015);
  }

  /** Mechanical click — hammer/bolt की टिक। */
  private mechClick(when: number, gain: number) {
    this.noise(0.03, 3500, gain, "bandpass", when);
    this.tone(1400, 0.025, gain * 0.7, "square", 900, when);
  }

  /** Layered gunshot: crack + bass + click + echo + shell। हर shot pitch vary। */
  playShot(kind: GunName) {
    const t = performance.now();
    const gap = kind === "shotgun" ? 200 : kind === "pistol" ? 120 : 90;
    if (t - this.lastFire < gap) return;
    this.lastFire = t;
    if (!this.ctx || !this.enabled) return;
    const pv = 0.94 + Math.random() * 0.12; // हर shot थोड़ा अलग
    // assets file हो तो वही crack+thump देगी
    const buf = this.shotBufs[kind];
    if (buf && this.ctx && this.master) {
      try {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = pv;
        const g = this.ctx.createGain();
        g.gain.value = kind === "shotgun" ? 0.9 : 0.75;
        src.connect(g);
        g.connect(this.master);
        src.start();
      } catch { /* ignore — synth नीचे */ }
      if (this.shotBufs[kind]) {
        this.mechClick(0.03, 0.18);
        this.shellTick(0.65 + Math.random() * 0.25);
        return;
      }
    }
    if (kind === "pistol") {
      this.noise(0.07, 5200, 0.5, "highpass", 0, pv); // tez crack
      this.tone(210 * pv, 0.09, 0.3, "square", 80, 0, 1); // bass thump
      this.tone(300 * pv, 0.1, 0.18, "sine", 90, 0.005, 1);
      this.mechClick(0.035, 0.2);
    } else if (kind === "shotgun") {
      this.noise(0.1, 3800, 0.55, "highpass", 0, pv);
      this.noise(0.3, 750, 0.7, "lowpass", 0, pv);
      this.tone(85, 0.3, 0.6, "square", 30, 0, pv);
      this.tone(55, 0.34, 0.45, "sine", 26, 0.02, pv);
      this.mechClick(0.05, 0.3); // pump clack
      this.noise(0.05, 1800, 0.25, "bandpass", 0.22); // pump back
    } else {
      this.noise(0.09, 4200, 0.5, "highpass", 0, pv);
      this.noise(0.12, 2800, 0.42, "lowpass", 0, pv);
      this.tone(150, 0.11, 0.42, "square", 48, 0, pv);
      this.tone(1200, 0.05, 0.1, "sawtooth", 320, 0, pv);
      this.mechClick(0.03, 0.16);
    }
    this.shellTick(0.65 + Math.random() * 0.25);
  }

  playFire() {
    this.playShot("rifle");
  }

  /** Distant enemy shot — हल्की, दूर वाली आवाज़। */
  playEnemyFire() {
    this.noise(0.09, 1400, 0.22);
    this.tone(220, 0.08, 0.16, "square", 90);
  }

  playReload() {
    this.tone(300, 0.05, 0.25, "square", 150);
    this.noise(0.05, 2000, 0.3, "bandpass", 0.02);
    this.tone(220, 0.06, 0.3, "square", 120, 0.55);
    this.noise(0.06, 1500, 0.35, "bandpass", 0.57);
    this.tone(500, 0.07, 0.25, "square", 900, 1.3);
    this.noise(0.08, 4000, 0.3, "highpass", 1.32);
  }

  playHit() {
    this.tone(1200, 0.09, 0.3, "sine", 1600);
    this.noise(0.05, 5000, 0.15, "highpass");
  }

  playHeadshot() {
    this.tone(900, 0.07, 0.35, "sine", 1800);
    this.tone(1800, 0.12, 0.3, "sine", 2400, 0.07);
  }

  playEmpty() {
    this.tone(2000, 0.03, 0.2, "square");
    this.tone(1400, 0.04, 0.2, "square", 900, 0.05);
  }

  playLock() {
    this.tone(700, 0.08, 0.28, "sine", 1400);
  }

  playCountdown(n: number) {
    if (n <= 0) {
      this.tone(880, 0.35, 0.4, "sine");
      this.tone(1320, 0.35, 0.25, "sine", undefined, 0.02);
    } else {
      this.tone(440, 0.16, 0.35, "sine");
    }
  }

  playRoundStart() {
    this.tone(660, 0.12, 0.3, "triangle");
    this.tone(990, 0.18, 0.3, "triangle", undefined, 0.12);
  }

  playDamageTaken() {
    this.noise(0.18, 600, 0.5);
    this.tone(110, 0.2, 0.4, "sawtooth", 45);
  }

  playDodge() {
    this.noise(0.15, 2500, 0.2, "bandpass");
    this.tone(500, 0.12, 0.15, "sine", 900);
  }

  playVictory() {
    const seq = [523, 659, 784, 1046, 1318];
    seq.forEach((f, i) => this.tone(f, 0.22, 0.3, "triangle", undefined, i * 0.13));
  }

  playDefeat() {
    const seq = [400, 350, 300, 200];
    seq.forEach((f, i) => this.tone(f, 0.28, 0.3, "sawtooth", f * 0.9, i * 0.18));
  }

  playClick() {
    this.tone(800, 0.05, 0.2, "sine", 1000);
  }
}

export const audio = new AudioEngine();
