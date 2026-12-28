// Original guns: Pistol "VK-7 SPARK" + Rifle "VK-9 PULSE" + Shotgun "VK-12 MAUL"
// + tactical gloved hands (First Person View).
// Real physics: spring-damper recoil (kick/rise/roll), hand lag, slide/bolt/pump,
// weighty sway springs, bouncing shells. Pools: 8 shells / 8 tracers / 4 smoke.

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { GunKind } from "./settings";

export type GunQuality = "high" | "medium" | "low";
export type GunDisplay = "portrait" | "landscape";

export interface GunOpts {
  lowSpec?: boolean;
}

// Fixed pools (एक बार allocate — हर गोली पर कुछ नया नहीं)
const SHELL_POOL = 8;
const TRACER_POOL = 8;
const SMOKE_POOL = 4;
const SHELL_FLOOR = -0.85; // उछलने वाली ज़मीन (gun-space)

// Scratch temps — हर frame reuse
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);

// rx/ry = gun का झुकाव; ry + = नली crosshair की ओर
const PRESET: Record<GunDisplay, { side: number; y: number; z: number; rx: number; ry: number; rz: number; s: number }> = {
  portrait: { side: 0.42, y: -0.35, z: -0.78, rx: 0.0, ry: 0.07, rz: 0.015, s: 0.84 },
  landscape: { side: 0.36, y: -0.36, z: -0.86, rx: 0.02, ry: 0.17, rz: 0.03, s: 1.28 },
};

interface ShellItem { mesh: THREE.Mesh; vel: THREE.Vector3; rot: THREE.Vector3; life: number; active: boolean }
// Traveling tracer: muzzle से target तक speed + हल्का gravity drop
interface TracerItem {
  mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial;
  sx: number; sy: number; sz: number; // start
  dx: number; dy: number; dz: number; // dir
  speed: number; t: number; dur: number;
  active: boolean;
}
const TRACER_RANGE: Record<GunKind, number> = { pistol: 9, rifle: 10, shotgun: 4.5, sniper: 14 };
const TRACER_SPEED = 30;
const TRACER_G = 3.5; // हल्का drop
interface SmokeItem { sprite: THREE.Sprite; mat: THREE.SpriteMaterial; vel: THREE.Vector3; life: number; maxLife: number; active: boolean }

interface Variant {
  group: THREE.Group;
  muzzle: THREE.Object3D;
  action: THREE.Object3D | null; // slide / bolt / pump
  actionBase: number;
  actionKind: "slide" | "bolt" | "pump" | "none";
  mag: THREE.Group;
  magBaseY: number;
  leftHand: { x: number; y: number; z: number; rx: number };
  flash: number; // flash base size
}

function makeSmokeTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, "rgba(220,220,225,0.5)");
  grad.addColorStop(0.5, "rgba(180,180,190,0.25)");
  grad.addColorStop(1, "rgba(150,150,160,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function makeFlashTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d")!;
  g.translate(64, 64);
  const grad = g.createRadialGradient(0, 0, 2, 0, 0, 60);
  grad.addColorStop(0, "rgba(255,255,230,1)");
  grad.addColorStop(0.25, "rgba(255,220,120,0.95)");
  grad.addColorStop(0.55, "rgba(255,140,40,0.6)");
  grad.addColorStop(1, "rgba(255,80,0,0)");
  g.fillStyle = grad;
  for (let i = 0; i < 6; i++) {
    g.rotate(Math.PI / 3);
    g.beginPath();
    g.moveTo(0, -4);
    g.lineTo(i % 2 ? 38 : 60, 0);
    g.lineTo(0, 4);
    g.closePath();
    g.fill();
  }
  g.beginPath();
  g.arc(0, 0, 9, 0, Math.PI * 2);
  g.fill();
  return new THREE.CanvasTexture(c);
}

export class GunScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private gun = new THREE.Group();
  private hands = new THREE.Group();
  private muzzleFlash!: THREE.Sprite;
  private muzzleLight!: THREE.PointLight;
  private leftHand!: THREE.Group;
  private triggerFinger!: THREE.Mesh;
  private canvas: HTMLCanvasElement;
  private lowSpec: boolean;

  private variants: Record<GunKind, Variant> | null = null;
  private current: GunKind = "rifle";
  private recoilMul = 1;

  private shells: ShellItem[] = [];
  private tracers: TracerItem[] = [];
  private smokes: SmokeItem[] = [];
  private shellCursor = 0;
  private tracerCursor = 0;
  private smokeCursor = 0;
  private capShells = SHELL_POOL;
  private capTracers = TRACER_POOL;
  private capSmoke = SMOKE_POOL;
  private smokeTex: THREE.Texture;
  private flashTex: THREE.Texture;

  // springs: recoil pitch + yaw + roll, hand lag, sway
  private recoil = 0;
  private recoilVel = 0;
  private recoilYaw = 0;
  private recoilYawVel = 0;
  private roll = 0;
  private rollVel = 0;
  private handLag = 0;
  private handLagVel = 0;
  private swayX = 0;
  private swayY = 0;
  private swayVelX = 0;
  private swayVelY = 0;
  private targetSwayX = 0;
  private targetSwayY = 0;
  private heat = 0;
  private triggerPull = 0;
  private actionT = 0; // slide/bolt/pump 1→0
  private aimX = 0;
  private aimY = 0;
  private targetAimX = 0;
  private targetAimY = 0;
  private flashLife = 0;
  private reloadT = -1;
  private time = 0;
  private bobPhase = 0;
  private raiseT = 0;
  private displayBlend = 0;
  private lhCur = { x: -0.01, y: -0.12, z: -0.28, rx: -0.2 };

  constructor(canvas: HTMLCanvasElement, opts?: GunOpts) {
    this.canvas = canvas;
    this.lowSpec = opts?.lowSpec === true;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: !this.lowSpec,
      powerPreference: this.lowSpec ? "low-power" : "high-performance",
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.shadowMap.enabled = false;
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 60);
    this.camera.position.set(0, 0, 0);

    // धातु पर असली जैसी चमक (सिर्फ़ तेज़ फ़ोन पर)
    if (!this.lowSpec) {
      const pm = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environmentIntensity = 0.6;
      pm.dispose();
    }

    this.smokeTex = makeSmokeTexture();
    this.flashTex = makeFlashTexture();

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const key = new THREE.DirectionalLight(0xfff2dd, 1.4);
    key.position.set(1.5, 2.5, 1);
    this.scene.add(key);
    if (!this.lowSpec) {
      const rim = new THREE.DirectionalLight(0x88aaff, 0.5);
      rim.position.set(-2, 1, -1);
      this.scene.add(rim);
    }
    this.muzzleLight = new THREE.PointLight(0xffb45e, 0, 6, 2);
    this.scene.add(this.muzzleLight);

    this.buildGuns();
    this.buildHands();
    this.buildPools();
    this.gun.add(this.hands);
    this.scene.add(this.gun);
    this.gun.position.set(0.22, -0.52, -0.6);
    this.gun.rotation.set(0.35, -0.06, 0.015);
    this.setQuality(this.lowSpec ? "low" : "high");
    this.resize();
  }

  setQuality(q: GunQuality) {
    const dpr = window.devicePixelRatio || 1;
    if (q === "high") {
      this.renderer.setPixelRatio(Math.min(dpr, 2));
      this.capShells = 8; this.capTracers = 8; this.capSmoke = 4;
    } else if (q === "medium") {
      this.renderer.setPixelRatio(Math.min(dpr, 1.25));
      this.capShells = 6; this.capTracers = 6; this.capSmoke = 2;
    } else {
      this.renderer.setPixelRatio(1);
      this.capShells = 4; this.capTracers = 4; this.capSmoke = 0;
    }
    this.resize();
  }

  /** वज़न जैसा sway: phone के घुमाव (radians) से। */
  addSway(dx: number, dy: number) {
    this.targetSwayX = Math.max(-0.09, Math.min(0.09, this.targetSwayX + dx));
    this.targetSwayY = Math.max(-0.07, Math.min(0.07, this.targetSwayY + dy));
  }

  setRecoilMul(m: number) {
    this.recoilMul = m;
  }

  /** Gun बदलो — switch animation (नीचे+ऊपर) के साथ। */
  setGun(kind: GunKind) {
    if (!this.variants || this.current === kind) return;
    this.variants[this.current].group.visible = false;
    this.current = kind;
    this.variants[this.current].group.visible = true;
    this.raiseT = 0; // gun उठाने की animation दोबारा
    this.actionT = 0;
    this.reloadT = -1;
  }

  get gunKind(): GunKind {
    return this.current;
  }

  getHeat(): number {
    return this.heat;
  }

  private mat(color: number, metalness = 0.55, roughness = 0.45, emissive = 0x000000, emissiveIntensity = 0): THREE.Material {
    if (this.lowSpec) {
      return new THREE.MeshLambertMaterial({ color, emissive, emissiveIntensity });
    }
    return new THREE.MeshStandardMaterial({ color, metalness, roughness, emissive, emissiveIntensity });
  }

  private seg(hi: number, lo: number): number {
    return this.lowSpec ? lo : hi;
  }

  private box(w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    return mesh;
  }

  private cyl(rt: number, rb: number, h: number, m: THREE.Material, x = 0, y = 0, z = 0, rx = Math.PI / 2) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, this.seg(14, 7)), m);
    mesh.position.set(x, y, z);
    mesh.rotation.x = rx;
    return mesh;
  }

  private ball(r: number, m: THREE.Material, x: number, y: number, z: number) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, this.seg(8, 5), this.seg(8, 5)), m);
    mesh.position.set(x, y, z);
    return mesh;
  }

  private mats() {
    return {
      dark: this.mat(0x23262e, 0.7, 0.4),
      darker: this.mat(0x14161b, 0.6, 0.5),
      accent: this.mat(0x4a4538, 0.45, 0.6),
      gripMat: this.mat(0x2e333b, 0.3, 0.8),
      steel: this.mat(0x6b7078, 0.95, 0.32),
      glowCyan: this.mat(0x1a1d22, 0.8, 0.35),
      glowRed: this.mat(0x2a2d33, 0.8, 0.35),
      glove: this.mat(0x1b1e24, 0.15, 0.9),
      glovePad: this.mat(0x3a4048, 0.4, 0.6),
      skinGuard: this.mat(0x101216, 0.2, 0.9),
    };
  }

  private buildGuns() {
    const M = this.mats();
    const rifle = this.buildRifleBody(M);
    const pistol = this.buildPistolBody(M);
    const shotgun = this.buildShotgunBody(M);
    const sniper = this.buildSniperBody(M);
    this.variants = { rifle, pistol, shotgun, sniper };
    for (const k of ["rifle", "pistol", "shotgun", "sniper"] as GunKind[]) {
      this.variants[k].group.visible = k === this.current;
      this.gun.add(this.variants[k].group);
    }
    // muzzle flash (गोल soft texture, किनारे नहीं दिखते)
    const flashMat = new THREE.SpriteMaterial({
      map: this.flashTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0,
    });
    this.muzzleFlash = new THREE.Sprite(flashMat);
    this.muzzleFlash.scale.set(0.34, 0.34, 1);
    this.gun.add(this.muzzleFlash);
    this.syncFlashPos();
  }

  private syncFlashPos() {
    if (!this.variants) return;
    this.muzzleFlash.position.copy(this.variants[this.current].muzzle.position);
  }

  // ============ RIFLE "VK-9 PULSE" ============
  private buildRifleBody(M: ReturnType<GunScene["mats"]>): Variant {
    const g = new THREE.Group();
    const { dark, darker, accent, gripMat, steel, glowCyan, glowRed, skinGuard } = M;
    g.add(this.box(0.09, 0.11, 0.42, dark, 0, 0.02, 0.05));
    g.add(this.box(0.095, 0.03, 0.4, darker, 0, 0.085, 0.05));
    const rails = this.lowSpec ? 4 : 8;
    for (let i = 0; i < rails; i++) {
      g.add(this.box(0.098, 0.012, 0.02, darker, 0, 0.105, -0.1 + i * (0.32 / Math.max(1, rails - 1))));
    }
    const slits = this.lowSpec ? 2 : 3;
    for (const sx of [-1, 1]) {
      for (let i = 0; i < slits; i++) {
        g.add(this.box(0.004, 0.014, 0.07, glowCyan, sx * 0.047, 0.03, -0.02 + i * 0.1));
      }
    }
    g.add(this.box(0.092, 0.012, 0.3, accent, 0, -0.028, 0.06));
    g.add(this.cyl(0.032, 0.036, 0.3, darker, 0, 0.02, -0.3));
    g.add(this.box(0.07, 0.05, 0.22, dark, 0, 0.02, -0.3));
    const vents = this.lowSpec ? 2 : 4;
    for (let i = 0; i < vents; i++) {
      g.add(this.box(0.074, 0.01, 0.03, skinGuard, 0, 0.03, -0.22 - i * 0.05));
    }
    g.add(this.cyl(0.024, 0.024, 0.09, steel, 0, 0.02, -0.5));
    g.add(this.box(0.05, 0.02, 0.06, darker, 0, 0.02, -0.5));
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.02, -0.56);
    g.add(muzzle);
    g.add(this.box(0.08, 0.1, 0.16, gripMat, 0, 0.0, 0.32));
    g.add(this.box(0.07, 0.14, 0.05, darker, 0, -0.01, 0.41));
    g.add(this.box(0.03, 0.05, 0.1, accent, 0, 0.055, 0.33));
    const grip = this.box(0.055, 0.14, 0.06, gripMat, 0, -0.1, 0.12);
    grip.rotation.x = 0.25;
    g.add(grip);
    g.add(this.box(0.014, 0.045, 0.02, steel, 0, -0.065, 0.03));
    const guard = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.007, this.seg(8, 5), this.seg(16, 8), Math.PI * 1.2), darker);
    guard.position.set(0, -0.075, 0.035);
    guard.rotation.z = Math.PI * 0.9;
    guard.rotation.y = Math.PI / 2;
    g.add(guard);
    // bolt (fire पर चलता है)
    const bolt = this.box(0.03, 0.025, 0.07, steel, 0.045, 0.055, 0.14);
    g.add(bolt);
    g.add(this.box(0.005, 0.03, 0.08, skinGuard, 0.046, 0.045, 0.1));
    // magazine
    const mag = new THREE.Group();
    const magBody = this.box(0.05, 0.15, 0.07, gripMat, 0, 0, 0);
    magBody.rotation.x = 0.18;
    mag.add(magBody);
    mag.add(this.box(0.052, 0.03, 0.072, accent, 0, -0.06, 0.012));
    mag.add(this.box(0.02, 0.08, 0.075, glowRed, 0, 0.0, 0));
    mag.position.set(0, -0.11, -0.02);
    g.add(mag);
    const fore = this.box(0.05, 0.11, 0.055, gripMat, 0, -0.09, -0.28);
    fore.rotation.x = -0.15;
    g.add(fore);
    // holo sight
    g.add(this.box(0.02, 0.05, 0.02, darker, 0, 0.135, 0.02));
    g.add(this.box(0.07, 0.055, 0.015, darker, 0, 0.17, 0.02));
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.055, 0.04),
      new THREE.MeshBasicMaterial({ color: 0x223344, transparent: true, opacity: 0.22, side: THREE.DoubleSide })
    );
    glass.position.set(0, 0.17, 0.02);
    g.add(glass);
    g.add(this.ball(0.004, new THREE.MeshBasicMaterial({ color: 0xcc2222 }), 0, 0.17, 0.02));
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.012, 0.0012, this.seg(6, 4), this.seg(24, 10)),
      new THREE.MeshBasicMaterial({ color: 0xcc2222 })
    );
    ring.position.set(0, 0.17, 0.02);
    g.add(ring);
    return {
      group: g, muzzle, action: bolt, actionBase: 0.14, actionKind: "bolt",
      mag, magBaseY: -0.11,
      leftHand: { x: -0.01, y: -0.12, z: -0.28, rx: -0.2 },
      flash: 0.22,
    };
  }

  // ============ PISTOL "VK-7 SPARK" (compact) ============
  // rifle body + लंबी नली + बड़ा स्कोप
  private buildSniperBody(M: ReturnType<GunScene["mats"]>): Variant {
    const v = this.buildRifleBody(M);
    const z = v.muzzle.position.z, y = v.muzzle.position.y;
    v.group.add(this.cyl(0.013, 0.016, 0.3, M.steel, 0, y, z - 0.12));
    v.group.add(this.cyl(0.022, 0.022, 0.06, M.darker, 0, y, z - 0.28));
    v.group.add(this.cyl(0.028, 0.028, 0.26, M.darker, 0, 0.17, -0.1));
    v.group.add(this.cyl(0.042, 0.03, 0.07, M.dark, 0, 0.17, -0.26));
    v.group.add(this.cyl(0.03, 0.038, 0.05, M.dark, 0, 0.17, 0.05));
    v.muzzle.position.z = z - 0.31;
    return v;
  }

  private buildPistolBody(M: ReturnType<GunScene["mats"]>): Variant {
    const g = new THREE.Group();
    const { dark, darker, accent, gripMat, steel, glowCyan, skinGuard } = M;
    // slide (fire पर पीछे चलता है)
    const slide = new THREE.Group();
    slide.add(this.box(0.068, 0.068, 0.24, dark, 0, 0, 0));
    const sers = this.lowSpec ? 2 : 3;
    for (const sx of [-1, 1]) {
      for (let i = 0; i < sers; i++) {
        slide.add(this.box(0.004, 0.04, 0.014, skinGuard, sx * 0.035, 0.005, 0.07 - i * 0.03));
      }
    }
    slide.add(this.box(0.07, 0.012, 0.2, accent, 0, -0.028, 0));
    slide.add(this.box(0.004, 0.012, 0.06, glowCyan, 0, 0.02, -0.05));
    slide.position.set(0, 0.035, -0.1);
    g.add(slide);
    // frame
    g.add(this.box(0.06, 0.045, 0.2, darker, 0, -0.005, -0.08));
    g.add(this.cyl(0.018, 0.018, 0.05, steel, 0, 0.035, -0.245));
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.035, -0.28);
    g.add(muzzle);
    // sights
    g.add(this.box(0.008, 0.02, 0.008, darker, 0, 0.078, -0.2));
    g.add(this.ball(0.005, new THREE.MeshBasicMaterial({ color: 0xdddddd }), 0, 0.088, -0.2));
    g.add(this.box(0.03, 0.018, 0.01, darker, 0, 0.076, 0.0));
    // grip + trigger
    const grip = this.box(0.055, 0.13, 0.06, gripMat, 0, -0.1, 0.06);
    grip.rotation.x = 0.22;
    g.add(grip);
    g.add(this.box(0.012, 0.04, 0.018, steel, 0, -0.06, -0.01));
    const guard = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.006, this.seg(8, 5), this.seg(16, 8), Math.PI * 1.2), darker);
    guard.position.set(0, -0.07, -0.005);
    guard.rotation.z = Math.PI * 0.9;
    guard.rotation.y = Math.PI / 2;
    g.add(guard);
    // mag (छोटी)
    const mag = new THREE.Group();
    mag.add(this.box(0.045, 0.09, 0.055, gripMat, 0, 0, 0));
    mag.add(this.box(0.047, 0.02, 0.057, accent, 0, -0.04, 0));
    mag.position.set(0, -0.13, 0.055);
    g.add(mag);
    // back strap glow
    g.add(this.box(0.02, 0.06, 0.012, glowCyan, 0, -0.06, 0.095));
    return {
      group: g, muzzle, action: slide, actionBase: -0.1, actionKind: "slide",
      mag, magBaseY: -0.13,
      leftHand: { x: 0.02, y: -0.175, z: 0.1, rx: -0.05 },
      flash: 0.17,
    };
  }

  // ============ SHOTGUN "VK-12 MAUL" (pump) ============
  private buildShotgunBody(M: ReturnType<GunScene["mats"]>): Variant {
    const g = new THREE.Group();
    const { dark, darker, accent, gripMat, steel, glowRed, skinGuard } = M;
    // receiver
    g.add(this.box(0.085, 0.1, 0.24, dark, 0, 0.02, 0.08));
    g.add(this.box(0.087, 0.02, 0.2, accent, 0, -0.025, 0.08));
    // thick barrel + tube
    g.add(this.cyl(0.03, 0.03, 0.4, darker, 0, 0.03, -0.26));
    g.add(this.cyl(0.034, 0.034, 0.06, steel, 0, 0.03, -0.47));
    g.add(this.cyl(0.02, 0.02, 0.32, steel, 0, -0.02, -0.24));
    const muzzle = new THREE.Object3D();
    muzzle.position.set(0, 0.03, -0.52);
    g.add(muzzle);
    // heat shield vents
    const vents = this.lowSpec ? 2 : 3;
    for (let i = 0; i < vents; i++) {
      g.add(this.box(0.07, 0.012, 0.05, skinGuard, 0, 0.055, -0.2 - i * 0.08));
    }
    // pump (fire पर आगे-पीछे)
    const pump = new THREE.Group();
    pump.add(this.box(0.078, 0.075, 0.12, gripMat, 0, 0, 0));
    pump.add(this.box(0.08, 0.02, 0.1, accent, 0, 0.028, 0));
    pump.position.set(0, -0.02, -0.28);
    g.add(pump);
    // stock + grip + trigger
    g.add(this.box(0.08, 0.1, 0.16, gripMat, 0, 0.0, 0.3));
    g.add(this.box(0.07, 0.14, 0.05, darker, 0, -0.01, 0.39));
    const grip = this.box(0.055, 0.13, 0.06, gripMat, 0, -0.1, 0.1);
    grip.rotation.x = 0.25;
    g.add(grip);
    g.add(this.box(0.014, 0.042, 0.02, steel, 0, -0.062, 0.02));
    const guard = new THREE.Mesh(new THREE.TorusGeometry(0.034, 0.007, this.seg(8, 5), this.seg(16, 8), Math.PI * 1.2), darker);
    guard.position.set(0, -0.072, 0.02);
    guard.rotation.z = Math.PI * 0.9;
    guard.rotation.y = Math.PI / 2;
    g.add(guard);
    // side shell holder (decoration)
    for (let i = 0; i < 3; i++) {
      g.add(this.cyl(0.011, 0.011, 0.045, glowRed, 0.055, 0.03, 0.02 + i * 0.05, 0));
    }
    // bead sight
    g.add(this.ball(0.005, new THREE.MeshBasicMaterial({ color: 0xdddddd }), 0, 0.062, -0.46));
    // shell (reload में load होता दिखता है)
    const mag = new THREE.Group();
    mag.add(this.cyl(0.016, 0.016, 0.06, accent, 0, 0, 0, 0.3));
    mag.position.set(0, -0.045, 0.1);
    g.add(mag);
    return {
      group: g, muzzle, action: pump, actionBase: -0.28, actionKind: "pump",
      mag, magBaseY: -0.045,
      leftHand: { x: -0.01, y: -0.115, z: -0.3, rx: -0.2 },
      flash: 0.34,
    };
  }

  // ============ HANDS (shared rig, lag group में) ============
  private buildHands() {
    const M = this.mats();
    const { glove, glovePad, skinGuard } = M;
    const rHand = new THREE.Group();
    rHand.add(this.box(0.07, 0.09, 0.075, glove, 0, 0, 0));
    const fingerX = [-0.024, -0.008, 0.008];
    for (const fx of fingerX) {
      const seg1 = this.cyl(0.0105, 0.0105, 0.035, glove, fx, -0.015, -0.05, 0.3);
      seg1.rotation.x = 1.0;
      rHand.add(seg1);
      rHand.add(this.ball(0.0105, glove, fx, -0.032, -0.062));
    }
    this.triggerFinger = this.cyl(0.0105, 0.0095, 0.062, glove, 0.026, -0.045, -0.045, 0.2);
    this.triggerFinger.rotation.x = 1.35;
    rHand.add(this.triggerFinger);
    const rThumb = this.cyl(0.011, 0.012, 0.06, glove, 0.045, 0.02, -0.01, 0.5);
    rThumb.rotation.z = -0.7;
    rThumb.rotation.x = 0.6;
    rHand.add(rThumb);
    for (let i = 0; i < 3; i++) {
      rHand.add(this.box(0.02, 0.022, 0.032, glovePad, -0.024 + i * 0.016, 0.028, -0.028));
    }
    rHand.add(this.box(0.05, 0.025, 0.06, glovePad, 0.012, -0.052, 0.01));
    rHand.add(this.cyl(0.032, 0.036, 0.12, skinGuard, 0, -0.09, 0.045, 0.5));
    rHand.position.set(0.035, -0.1, 0.14);
    rHand.rotation.set(0.25, -0.15, 0.1);
    this.hands.add(rHand);

    this.leftHand = new THREE.Group();
    this.leftHand.add(this.box(0.068, 0.085, 0.07, glove, 0, 0, 0));
    for (let i = 0; i < 4; i++) {
      const f = this.cyl(0.0105, 0.0105, 0.058, glove, -0.024 + i * 0.016, 0.005, 0.052, 0.4);
      f.rotation.x = -1.05;
      this.leftHand.add(f);
      this.leftHand.add(this.ball(0.0105, glove, -0.024 + i * 0.016, -0.012, 0.068));
    }
    const lThumb = this.cyl(0.011, 0.012, 0.06, glove, -0.045, 0.02, 0.01, 0.5);
    lThumb.rotation.z = 0.7;
    lThumb.rotation.x = -0.6;
    this.leftHand.add(lThumb);
    for (let i = 0; i < 4; i++) {
      this.leftHand.add(this.box(0.015, 0.02, 0.03, glovePad, -0.024 + i * 0.016, 0.028, 0.026));
    }
    this.leftHand.add(this.cyl(0.032, 0.036, 0.14, skinGuard, 0.01, -0.1, -0.03, 0.55));
    this.leftHand.position.set(this.lhCur.x, this.lhCur.y, this.lhCur.z);
    this.leftHand.rotation.set(-0.2, 0.2, -0.08);
    this.hands.add(this.leftHand);
  }

  private buildPools() {
    const shellGeo = new THREE.BoxGeometry(0.02, 0.02, 0.035);
    const shellMat = new THREE.MeshLambertMaterial({ color: 0xd8a833 });
    for (let i = 0; i < SHELL_POOL; i++) {
      const mesh = new THREE.Mesh(shellGeo, shellMat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shells.push({ mesh, vel: new THREE.Vector3(), rot: new THREE.Vector3(), life: 0, active: false });
    }
    const tracerGeo = new THREE.CylinderGeometry(0.003, 0.006, 1.2, this.seg(6, 4), 1, true);
    tracerGeo.translate(0, -0.6, 0);
    tracerGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < TRACER_POOL; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffe28a, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const mesh = new THREE.Mesh(tracerGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.tracers.push({ mesh, mat, sx: 0, sy: 0, sz: 0, dx: 0, dy: 0, dz: -1, speed: TRACER_SPEED, t: 0, dur: 0.3, active: false });
    }
    for (let i = 0; i < SMOKE_POOL; i++) {
      const mat = new THREE.SpriteMaterial({ map: this.smokeTex, transparent: true, opacity: 0, depthWrite: false });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.scene.add(sprite);
      this.smokes.push({ sprite, mat, vel: new THREE.Vector3(), life: 0, maxLife: 0.9, active: false });
    }
  }

  setAim(nx: number, ny: number) {
    this.targetAimX = nx > 1 ? 1 : nx < -1 ? -1 : nx;
    this.targetAimY = ny > 1 ? 1 : ny < -1 ? -1 : ny;
  }

  fire() {
    if (!this.variants) return;
    const heatKick = (1 + this.heat * 0.9) * this.recoilMul;
    this.recoilVel += 4.6 * heatKick;
    this.recoilYawVel += (Math.random() - 0.5) * 1.4 * heatKick;
    this.rollVel += ((Math.random() - 0.5) * 2.2 + 0.25) * this.recoilMul;
    this.heat = Math.min(1, this.heat + 0.14);
    this.triggerPull = 1;
    this.actionT = 1;
    this.flashLife = 1;
    this.syncFlashPos();
    this.muzzleFlash.material.rotation = Math.random() * Math.PI * 2;
    const base = this.variants[this.current].flash;
    const s = base + Math.random() * 0.06;
    this.muzzleFlash.scale.set(s, s, 1);
    this.spawnTracer();
    this.spawnShell();
    if (this.capSmoke > 0 && (this.current === "shotgun" || Math.random() < 0.6)) this.spawnSmoke();
  }

  startReload() {
    if (this.reloadT < 0) this.reloadT = 0;
  }

  get isReloading() {
    return this.reloadT >= 0 && this.reloadT < 1;
  }

  private muzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    if (!this.variants) return out.set(0, 0, 0);
    return this.variants[this.current].muzzle.getWorldPosition(out);
  }

  private spawnTracer() {
    for (let n = 0; n < this.capTracers; n++) {
      this.tracerCursor++;
      if (this.tracerCursor >= this.capTracers) this.tracerCursor = 0;
      const tr = this.tracers[this.tracerCursor];
      if (tr.active) continue;
      this.muzzleWorld(_v1);
      _dir.set((Math.random() - 0.5) * 0.12, (Math.random() - 0.5) * 0.12 + 0.2, -10).sub(_v1).normalize();
      _v2.copy(_dir).multiplyScalar(-1);
      tr.sx = _v1.x; tr.sy = _v1.y; tr.sz = _v1.z;
      tr.dx = _dir.x; tr.dy = _dir.y; tr.dz = _dir.z;
      tr.speed = TRACER_SPEED;
      tr.dur = TRACER_RANGE[this.current] / TRACER_SPEED;
      tr.t = 0;
      tr.mesh.position.copy(_v1);
      tr.mesh.quaternion.setFromUnitVectors(_zAxis, _v2);
      tr.mat.opacity = 0.95;
      tr.mesh.visible = true;
      tr.active = true;
      return;
    }
  }

  private spawnShell() {
    for (let n = 0; n < this.capShells; n++) {
      this.shellCursor++;
      if (this.shellCursor >= this.capShells) this.shellCursor = 0;
      const sh = this.shells[this.shellCursor];
      if (sh.active) continue;
      this.muzzleWorld(_v1);
      sh.mesh.position.set(_v1.x + 0.35, _v1.y + 0.05, _v1.z + 0.9);
      sh.vel.set(0.9 + Math.random() * 0.5, 1.1 + Math.random() * 0.4, 0.5 + Math.random() * 0.4);
      sh.rot.set(Math.random() * 12, Math.random() * 12, Math.random() * 12);
      sh.mesh.visible = true;
      sh.life = 1.4;
      sh.active = true;
      return;
    }
  }

  private spawnSmoke() {
    for (let n = 0; n < this.capSmoke; n++) {
      this.smokeCursor++;
      if (this.smokeCursor >= this.capSmoke) this.smokeCursor = 0;
      const sm = this.smokes[this.smokeCursor];
      if (sm.active) continue;
      this.muzzleWorld(_v1);
      sm.sprite.position.copy(_v1);
      const s = 0.07 + Math.random() * 0.05;
      sm.sprite.scale.set(s, s, 1);
      sm.vel.set((Math.random() - 0.5) * 0.2, 0.35 + Math.random() * 0.25, 0.15);
      sm.mat.opacity = 0.18;
      sm.sprite.visible = true;
      sm.life = 0.9;
      sm.maxLife = 0.9;
      sm.active = true;
      return;
    }
  }

  update(dt: number, moving: boolean) {
    this.time += dt;
    const decay = 1 - Math.min(1, dt * 3.9);
    this.targetSwayX *= decay;
    this.targetSwayY *= decay;

    if (this.raiseT < 1) this.raiseT = Math.min(1, this.raiseT + dt / 0.7);
    const rt = 1 - this.raiseT;
    const raiseEase = 1 - rt * rt * rt;

    this.heat = Math.max(0, this.heat - dt * 1.1);
    this.triggerPull = Math.max(0, this.triggerPull - dt * 9);
    this.triggerFinger.rotation.x = 1.35 - this.triggerPull * 0.45;
    this.actionT = Math.max(0, this.actionT - dt * 3.5);

    // recoil springs: pitch + yaw + roll
    const stiffness = 130;
    const damping = 15;
    for (let left = dt; left > 0; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      this.recoilVel += (-stiffness * this.recoil - damping * this.recoilVel) * h;
      this.recoil += this.recoilVel * h;
    }
    if (this.recoil < -0.15) this.recoil = -0.15; else if (this.recoil > 1.3) this.recoil = 1.3;
    this.recoilYawVel += (-stiffness * this.recoilYaw - damping * this.recoilYawVel) * dt;
    this.recoilYaw += this.recoilYawVel * dt;
    if (this.recoilYaw < -0.5) this.recoilYaw = -0.5; else if (this.recoilYaw > 0.5) this.recoilYaw = 0.5;
    this.rollVel += (-stiffness * this.roll - damping * this.rollVel) * dt;
    this.roll += this.rollVel * dt;
    if (this.roll < -0.4) this.roll = -0.4; else if (this.roll > 0.4) this.roll = 0.4;
    const kick = this.recoil > 0 ? this.recoil : 0;

    // हाथ देरी से साथ हिलें (lag spring)
    this.handLagVel += ((kick - this.handLag) * 55 - this.handLagVel * 9) * dt;
    this.handLag += this.handLagVel * dt;
    this.hands.position.z = -this.handLag * 0.05;
    this.hands.position.y = -this.handLag * 0.025;

    // वज़नी sway (spring + हल्का overshoot)
    this.swayVelX += ((this.targetSwayX - this.swayX) * 60 - this.swayVelX * 7.5) * dt;
    this.swayX += this.swayVelX * dt;
    this.swayVelY += ((this.targetSwayY - this.swayY) * 60 - this.swayVelY * 7.5) * dt;
    this.swayY += this.swayVelY * dt;
    const k6 = Math.min(1, dt * 6);
    this.aimX += (this.targetAimX - this.aimX) * k6;
    this.aimY += (this.targetAimY - this.aimY) * k6;

    if (moving) this.bobPhase += dt * 9;
    else this.bobPhase += dt * 1.6;
    const bobAmp = moving ? 0.014 : 0.004;
    const bobY = Math.sin(this.bobPhase) * bobAmp;
    const bobX = Math.cos(this.bobPhase * 0.5) * bobAmp * 0.7;
    const breathe = Math.sin(this.time * 1.4) * 0.004;
    const breathe2 = Math.cos(this.time * 0.9) * 0.003;

    // display preset blend
    const target = this.camera.aspect > 1 ? 1 : 0;
    this.displayBlend += (target - this.displayBlend) * Math.min(1, dt * 6);
    const b = this.displayBlend;
    const P = PRESET.portrait;
    const L = PRESET.landscape;
    const pz0 = P.z + (L.z - P.z) * b;
    // screen की चौड़ाई के हिसाब से दाईं ओर (हर phone पर)
    const halfW = Math.tan((this.camera.fov * Math.PI) / 360) * -pz0 * this.camera.aspect;
    const px = halfW * (P.side + (L.side - P.side) * b);
    const py = P.y + (L.y - P.y) * b;
    const pz = P.z + (L.z - P.z) * b;
    const prx = P.rx + (L.rx - P.rx) * b;
    const pry = P.ry + (L.ry - P.ry) * b;
    const prz = P.rz + (L.rz - P.rz) * b;
    const psc = P.s + (L.s - P.s) * b;

    // left hand: gun preset की ओर glide + reload offsets
    const V = this.variants ? this.variants[this.current] : null;
    const lp = V ? V.leftHand : { x: -0.01, y: -0.12, z: -0.28, rx: -0.2 };
    const lk = Math.min(1, dt * 5);
    this.lhCur.x += (lp.x - this.lhCur.x) * lk;
    this.lhCur.y += (lp.y - this.lhCur.y) * lk;
    this.lhCur.z += (lp.z - this.lhCur.z) * lk;
    this.lhCur.rx += (lp.rx - this.lhCur.rx) * lk;

    let reloadDip = 0;
    let reloadTilt = 0;
    let lhX = this.lhCur.x, lhY = this.lhCur.y, lhZ = this.lhCur.z, lhRX = this.lhCur.rx;
    if (this.reloadT >= 0) {
      this.reloadT += dt / 2.0;
      if (this.reloadT >= 1) {
        this.reloadT = -1;
      } else {
        const t = this.reloadT;
        const s = Math.sin(t * Math.PI);
        reloadDip = s * 0.09;
        reloadTilt = s * 0.35;
        if (t < 0.3) {
          const k = t / 0.3;
          lhX = this.lhCur.x + (0.01 - this.lhCur.x) * k;
          lhZ = this.lhCur.z + (-0.02 - this.lhCur.z) * k;
          lhY = this.lhCur.y - 0.1 * k;
        } else if (t < 0.55) {
          const k = (t - 0.3) / 0.25;
          const sk = Math.sin(k * Math.PI);
          lhY = this.lhCur.y - 0.1 - 0.06 * sk;
          lhX = 0.01 + 0.05 * sk;
        } else if (t < 0.8) {
          const k = (t - 0.55) / 0.25;
          lhX = 0.01;
          lhZ = -0.02;
          lhY = this.lhCur.y - 0.1 + 0.06 * k;
        } else {
          const k = (t - 0.8) / 0.2;
          lhX = 0.01 + (this.lhCur.x - 0.01) * k;
          lhZ = -0.02 + (this.lhCur.z + 0.02) * k;
          lhY = this.lhCur.y - 0.04 * (1 - k);
        }
        lhRX = this.lhCur.rx + s * 0.5;
      }
    }
    this.leftHand.position.set(lhX, lhY, lhZ);
    this.leftHand.rotation.x = lhRX;
    // active mag dip
    if (V) {
      let magY = V.magBaseY;
      let magVisible = true;
      if (this.reloadT >= 0) {
        const t = this.reloadT;
        if (t < 0.3) magY = V.magBaseY - 0.13 * (t / 0.3);
        else if (t < 0.55) { magY = V.magBaseY - 0.13; magVisible = ((t - 0.3) / 0.25) < 0.5; }
        else if (t < 0.8) magY = V.magBaseY - 0.13 + 0.13 * ((t - 0.55) / 0.25);
      }
      V.mag.position.y = magY;
      V.mag.visible = magVisible;
      // slide / bolt / pump
      if (V.action) {
        if (V.actionKind === "pump") {
          V.action.position.z = V.actionBase + Math.sin(this.actionT * Math.PI) * 0.1;
        } else {
          V.action.position.z = V.actionBase + this.actionT * (V.actionKind === "slide" ? 0.055 : 0.05);
        }
      }
    }

    const baseY = py + (1 - raiseEase) * -0.22;
    const baseRX = prx + (1 - raiseEase) * 0.37;
    this.gun.position.set(
      px + this.swayX + bobX + this.recoilYaw * 0.03,
      baseY + this.swayY + bobY + breathe - reloadDip - kick * 0.02,
      pz + kick * 0.085
    );
    this.gun.rotation.set(
      baseRX - kick * 0.09 - reloadTilt * 0.4 + breathe2 - this.aimY * 0.05,
      pry + this.swayX * 0.7 - this.aimX * 0.07 + this.recoilYaw * 0.06,
      prz + this.swayY * 0.4 - reloadTilt + this.roll * 0.06
    );
    this.gun.scale.setScalar(psc);

    // muzzle flash
    if (this.flashLife > 0) {
      this.flashLife -= dt / 0.07;
      const o = this.flashLife > 0 ? this.flashLife : 0;
      (this.muzzleFlash.material as THREE.SpriteMaterial).opacity = o;
      this.muzzleLight.intensity = o * 22;
      this.muzzleWorld(_v1);
      this.muzzleLight.position.copy(_v1);
    } else {
      (this.muzzleFlash.material as THREE.SpriteMaterial).opacity = 0;
      this.muzzleLight.intensity = 0;
    }

    // shells: gravity + rotation + floor bounce
    for (let i = 0; i < SHELL_POOL; i++) {
      const sh = this.shells[i];
      if (!sh.active) continue;
      sh.life -= dt;
      if (sh.life <= 0) { sh.active = false; sh.mesh.visible = false; continue; }
      sh.vel.y -= 6.5 * dt;
      const p = sh.mesh.position;
      p.x += sh.vel.x * dt; p.y += sh.vel.y * dt; p.z += sh.vel.z * dt;
      if (p.y < SHELL_FLOOR) {
        p.y = SHELL_FLOOR;
        if (sh.vel.y < -0.6) {
          sh.vel.y *= -0.45;
          sh.vel.x *= 0.7;
          sh.vel.z *= 0.7;
          sh.rot.x *= 0.5; sh.rot.y *= 0.5; sh.rot.z *= 0.5;
        } else {
          sh.vel.set(0, 0, 0);
          sh.rot.set(0, 0, 0);
        }
      }
      const r = sh.mesh.rotation;
      r.x += sh.rot.x * dt; r.y += sh.rot.y * dt; r.z += sh.rot.z * dt;
    }
    // tracers travel: muzzle → target, speed + हल्का gravity drop
    for (let i = 0; i < TRACER_POOL; i++) {
      const tr = this.tracers[i];
      if (!tr.active) continue;
      tr.t += dt;
      if (tr.t >= tr.dur) { tr.active = false; tr.mesh.visible = false; continue; }
      const dist = tr.speed * tr.t;
      const hx = tr.sx + tr.dx * dist;
      const hy = tr.sy + tr.dy * dist - 0.5 * TRACER_G * tr.t * tr.t;
      const hz = tr.sz + tr.dz * dist;
      tr.mesh.position.set(hx, hy, hz);
      tr.mat.opacity = 0.95 * (1 - (tr.t / tr.dur) * 0.7);
    }
    // smoke rise
    for (let i = 0; i < SMOKE_POOL; i++) {
      const sm = this.smokes[i];
      if (!sm.active) continue;
      sm.life -= dt;
      if (sm.life <= 0) { sm.active = false; sm.sprite.visible = false; continue; }
      const k = 1 - sm.life / sm.maxLife;
      const p = sm.sprite.position;
      p.x += sm.vel.x * dt; p.y += sm.vel.y * dt; p.z += sm.vel.z * dt;
      const s = 0.08 + k * 0.16;
      sm.sprite.scale.set(s, s, 1);
      sm.mat.opacity = 0.18 * (sm.life / sm.maxLife);
    }

    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.renderer.dispose();
  }
}
