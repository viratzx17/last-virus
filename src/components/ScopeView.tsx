// स्कोप के अंदर से zoom: बाहर कैमरा 1x, लेंस के अंदर magnified तस्वीर + reticle।
import { useEffect, useRef, type RefObject } from "react";

interface Props {
  zoom: number;
  video: RefObject<HTMLVideoElement | null>;
  overlay: RefObject<HTMLCanvasElement | null>;
}

export function ScopeView({ zoom, video, overlay }: Props) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    let raf = 0, last = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < 30) return;
      last = now;
      const c = ref.current, v = video.current;
      const g = c?.getContext("2d");
      if (!c || !g || !v || !v.videoWidth) return;
      const W = c.clientWidth, H = c.clientHeight;
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
      const cx = W / 2, cy = H / 2;
      const R = Math.min(W, H) * (zoom >= 4 ? 0.46 : 0.34);
      g.clearRect(0, 0, W, H);
      // 4x/8x: लेंस के बाहर काला; 2x: बाहर का नज़ारा खुला
      if (zoom >= 4) { g.fillStyle = "#000"; g.fillRect(0, 0, W, H); }
      g.save();
      g.beginPath();
      g.arc(cx, cy, R, 0, Math.PI * 2);
      g.clip();
      const s = Math.max(W / v.videoWidth, H / v.videoHeight) * zoom;
      const half = R / s;
      g.drawImage(v, v.videoWidth / 2 - half, v.videoHeight / 2 - half, half * 2, half * 2, cx - R, cy - R, R * 2, R * 2);
      const o = overlay.current;
      if (o && o.width) g.drawImage(o, cx - R / zoom, cy - R / zoom, (R * 2) / zoom, (R * 2) / zoom, cx - R, cy - R, R * 2, R * 2);
      // लेंस के किनारे की परछाईं
      const shade = g.createRadialGradient(cx, cy, R * 0.72, cx, cy, R);
      shade.addColorStop(0, "rgba(0,0,0,0)");
      shade.addColorStop(1, "rgba(0,0,0,0.85)");
      g.fillStyle = shade;
      g.fillRect(cx - R, cy - R, R * 2, R * 2);
      g.restore();

      const line = (x1: number, y1: number, x2: number, y2: number, w: number, color = "#050505") => {
        g.strokeStyle = color; g.lineWidth = w;
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      };
      const ring = (r: number, w: number, color: string) => {
        g.strokeStyle = color; g.lineWidth = w;
        g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
      };
      ring(R + 5, 12, "#0b0c0e");
      ring(R - 2, 2, "#3b3f45");
      if (zoom === 2) {
        // holographic red sight
        ring(R * 0.16, 2, "#ff2d2d");
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line(cx + dx * R * 0.16, cy + dy * R * 0.16, cx + dx * R * 0.24, cy + dy * R * 0.24, 2, "#ff2d2d");
      } else {
        // crosshair: बाहर मोटी, बीच में पतली + mil-dots
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          line(cx + dx * R, cy + dy * R, cx + dx * R * 0.55, cy + dy * R * 0.55, 5);
          line(cx + dx * R * 0.55, cy + dy * R * 0.55, cx + dx * 5, cy + dy * 5, 1.2);
          for (let i = 1; i <= 4; i++) {
            g.fillStyle = "#050505";
            g.beginPath(); g.arc(cx + dx * R * i * 0.11, cy + dy * R * i * 0.11, 2, 0, Math.PI * 2); g.fill();
          }
        }
      }
      g.fillStyle = "#ff2d2d";
      g.beginPath(); g.arc(cx, cy, 2.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#fff";
      g.font = "bold 13px sans-serif";
      g.fillText(`${zoom}x`, cx + R * 0.45, cy + R * 0.6);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [zoom, video, overlay]);
  return <canvas ref={ref} className="pointer-events-none absolute inset-0 h-full w-full" />;
}
