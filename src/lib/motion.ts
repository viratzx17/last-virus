// Phone की दिशा (gyroscope) → bullet hole अपनी जगह टिके रहें + gun में वज़न जैसा sway।
import * as THREE from "three";

const q = new THREE.Quaternion();
const prev = new THREE.Quaternion();
const q1 = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
const q0 = new THREE.Quaternion();
const euler = new THREE.Euler();
const zAxis = new THREE.Vector3(0, 0, 1);
const tmp = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const D = Math.PI / 180;
let live = false;

function screenAngle(): number {
  return window.screen?.orientation?.angle ?? Number((window as unknown as { orientation?: number }).orientation ?? 0);
}

/** हर deviceorientation event पर; लौटाता है पिछली बार से घुमाव (camera axes, radians)। */
export function updatePose(e: DeviceOrientationEvent): { x: number; y: number } | null {
  if (e.alpha === null || e.beta === null || e.gamma === null) return null;
  euler.set(e.beta * D, e.alpha * D, -e.gamma * D, "YXZ");
  q.setFromEuler(euler).multiply(q1).multiply(q0.setFromAxisAngle(zAxis, -screenAngle() * D));
  if (!live) { live = true; prev.copy(q); return null; }
  tmpQ.copy(prev).invert().multiply(q);
  prev.copy(q);
  const s = tmpQ.w < 0 ? -2 : 2;
  return { x: tmpQ.x * s, y: tmpQ.y * s };
}

export function hasPose(): boolean {
  return live;
}

/** screen point → दुनिया में दिशा। f = focal length px */
export function toWorld(x: number, y: number, W: number, H: number, f: number): THREE.Vector3 {
  return new THREE.Vector3(x - W / 2, H / 2 - y, -f).normalize().applyQuaternion(q);
}

/** दुनिया की दिशा → अभी screen पर कहाँ (पीछे हो तो null)। */
export function toScreen(dir: THREE.Vector3, W: number, H: number, f: number): { x: number; y: number } | null {
  tmp.copy(dir).applyQuaternion(tmpQ.copy(q).invert());
  if (tmp.z > -0.2) return null;
  return { x: W / 2 + (tmp.x / -tmp.z) * f, y: H / 2 - (tmp.y / -tmp.z) * f };
}
