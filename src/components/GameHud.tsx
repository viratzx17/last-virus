// Game HUD — हर चीज़ की अपनी तय जगह; landscape और portrait दोनों।
import { Crosshair, Pause, RefreshCw } from "lucide-react";
import type { GunKind } from "../lib/settings";

export interface HudBar { name: string; hp: number; max: number; color: "green" | "red" | "blue" }

const GUN_LABEL: Record<GunKind, string> = { rifle: "RIFLE", pistol: "PISTOL", shotgun: "SHOTGUN", sniper: "SNIPER" };

function GunIcon({ kind }: { kind: GunKind }) {
  const d = kind === "sniper"
    ? "M1 12h30v-2h8l8 2v7H36l-3-3h-6l-2 7h-4l1-7h-7l-3 3H4zM14 4h16v4h-3v3h-3V8h-4v3h-3V8h-3z"
    : kind === "rifle"
    ? "M2 9h30l2-3h3v3h9v3H34l-2 2h-8l-2 8h-5l1-8h-4l-3 4H3l3-6H2z"
    : kind === "pistol"
      ? "M10 7h28v7H26l-2 3h-5l-3 8h-8l4-11h-2z"
      : "M2 9h44v3H30v3H18l-4 3-10 4-2-4 8-5H2z";
  return <svg viewBox="0 0 48 26" width="40" height="22" fill="currentColor" aria-hidden><path d={d} /></svg>;
}

function Bar({ bar, right }: { bar: HudBar; right?: boolean }) {
  const pct = Math.max(0, Math.min(100, (bar.hp / bar.max) * 100));
  return (
    <div className={`hud-panel hud-hp ${right ? "text-right" : ""}`}>
      <div className={`flex items-center justify-between gap-2 text-[11px] font-black ${right ? "flex-row-reverse" : ""}`}>
        <span className="truncate">{bar.name}</span>
        <span className="font-mono text-sm">{Math.ceil(bar.hp)}</span>
      </div>
      <div className={`mt-1 flex h-2.5 overflow-hidden rounded-sm bg-white/15 ${right ? "justify-end" : ""}`}>
        <div className={`hp-fill hp-${bar.color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function GameHud(props: {
  me: HudBar;
  enemy: HudBar | null;
  targets: number;
  center: string;
  sub: string;
  status: string;
  locked: boolean;
  ammo: number;
  mag: number;
  reloading: boolean;
  gun: GunKind;
  auto: boolean;
  zoom: number;
  onGun: (g: GunKind) => void;
  onAuto: () => void;
  onZoom: () => void;
  onReload: () => void;
  onFire: (down: boolean) => void;
  onMenu: () => void;
}) {
  const release = () => props.onFire(false);
  return (
    <div className="hud">
      <div className="hud-tl"><Bar bar={props.me} /></div>
      <div className="hud-tc">
        <div className="hud-panel text-center">
          <div className="font-mono text-lg font-black leading-tight">{props.center}</div>
          <div className="whitespace-nowrap text-[10px] font-bold text-white/65">{props.sub}</div>
        </div>
        <div className={`hud-status ${props.locked ? "text-rose-400" : "text-emerald-300"}`}>{props.status}</div>
      </div>
      <div className="hud-tr">
        {props.enemy ? <Bar bar={props.enemy} right /> : (
          <div className="hud-panel hud-hp flex items-center justify-end gap-2 text-[11px] font-black">
            <Crosshair size={14} /> TARGETS <span className="font-mono text-lg">{props.targets}</span>
          </div>
        )}
        <button className="hud-btn" onClick={props.onMenu} aria-label="Menu और settings"><Pause size={20} /></button>
      </div>

      <div className="hud-left">
        <button className={`hud-btn hud-round ${props.auto ? "is-on" : ""}`} onClick={props.onAuto}>
          <span>AUTO<br />{props.auto ? "ON" : "OFF"}</span>
        </button>
        <button className={`hud-btn hud-round ${props.zoom > 1 ? "is-on" : ""}`} onClick={props.onZoom}>
          <span>ZOOM<br />{props.zoom}x</span>
        </button>
      </div>

      <div className="hud-ammo hud-panel">
        <div className={`font-mono text-3xl font-black leading-none ${props.ammo <= props.mag * 0.25 ? "text-rose-400" : ""}`}>
          {props.ammo}<span className="text-sm text-white/45"> / {props.mag}</span>
        </div>
        <div className="mt-1 h-1 w-full overflow-hidden rounded bg-white/15">
          {props.reloading
            ? <div className="reload-fill h-full bg-amber-400" />
            : <div className="h-full bg-white/80" style={{ width: `${(props.ammo / props.mag) * 100}%` }} />}
        </div>
        <div className="mt-0.5 text-[9px] font-black tracking-widest text-white/55">{props.reloading ? "RELOADING" : GUN_LABEL[props.gun]}</div>
      </div>

      <div className="hud-guns">
        {(["pistol", "rifle", "shotgun", "sniper"] as GunKind[]).map((g) => (
          <button key={g} className={`hud-btn hud-gun ${g === props.gun ? "is-on" : ""}`} onClick={() => props.onGun(g)} aria-label={GUN_LABEL[g]}>
            <GunIcon kind={g} />
          </button>
        ))}
      </div>

      <div className="hud-fire">
        <button className="hud-btn hud-reload" onClick={props.onReload} disabled={props.reloading || props.ammo >= props.mag} aria-label="Reload">
          <RefreshCw size={24} className={props.reloading ? "animate-spin" : ""} />
        </button>
        <button
          className="hud-btn hud-trigger"
          onPointerDown={(e) => {
            e.preventDefault();
            try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
            props.onFire(true);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onContextMenu={(e) => e.preventDefault()}
        >
          FIRE
        </button>
      </div>
    </div>
  );
}
