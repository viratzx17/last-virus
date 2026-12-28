// PeerJS (WebRTC peer-to-peer) 1v1 networking.
// कोई Firebase / database / login नहीं। Host authoritative HP।

import Peer, { type DataConnection } from "peerjs";

export const NET_PREFIX = "arlt1-";
export type NetPhase = "lobby" | "countdown" | "playing" | "roundEnd" | "finished";
export type Role = "host" | "guest";

export interface MatchState {
  hh: number; // host HP
  gh: number; // guest HP
  round: number; // 1..3
  wh: number; // host round wins
  wg: number; // guest round wins
  phase: NetPhase;
  countdownStart: number;
  roundWinner: Role | null;
  matchWinner: Role | null;
  timerEnd: number; // round timer (host clock)
}

export type NetMsg =
  | { t: "hello"; name: string; color: "red" | "blue" }
  | { t: "ready"; ready: boolean }
  | { t: "state"; s: MatchState }
  | { t: "claim"; dmg: number; head: boolean } // guest→host: मैंने host को मारा
  | { t: "rematch" }
  | { t: "ping"; ts: number }
  | { t: "pong"; ts: number };

export type NetEvent =
  | { type: "open" }
  | { type: "opp"; name: string; color: "red" | "blue" }
  | { type: "oppReady"; ready: boolean }
  | { type: "state"; s: MatchState }
  | { type: "claim"; dmg: number; head: boolean }
  | { type: "rematch" }
  | { type: "pong"; rtt: number }
  | { type: "reconnecting"; left: number }
  | { type: "reconnected" }
  | { type: "timeout" }
  | { type: "fatal"; message: string };

export function roomId(code: string): string {
  return `${NET_PREFIX}room-${code}`;
}

export function randomCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function peerErrorHi(e: { type?: string }): string {
  switch (e.type) {
    case "unavailable-id": return "यह room code अभी इस्तेमाल में है।";
    case "peer-unavailable": return "Room नहीं मिला — code सही है? Host ने पहले Create किया हो और online हो।";
    case "network": return "Network error — internet check करो और दोबारा try करो।";
    case "server-error": return "Connection server busy है — 10 second बाद try करो।";
    case "socket-error": case "socket-closed": return "Server से connection टूटा — net check करके retry करो।";
    case "ssl-unavailable": return "HTTPS ज़रूरी है — http नहीं, https link से खोलो।";
    case "webrtc": return "इस browser में WebRTC नहीं चला — latest Chrome/Safari इस्तेमाल करो।";
    case "browser-incompatible": return "Browser पुराना है — Chrome/Safari update करो।";
    default: return "Connection में दिक्कत — दोबारा try करो।";
  }
}

const RECONNECT_TOTAL = 15; // seconds

export class NetSession {
  peer: Peer | null = null;
  conn: DataConnection | null = null;
  isHost = false;
  code = "";
  myName = "";
  myColor: "red" | "blue" = "red";
  oppName = "";
  oppColor: "red" | "blue" = "blue";
  onEvent: (e: NetEvent) => void = () => {};
  linkUp = false;

  private timers: number[] = [];
  private reconnectLeft = 0;
  private reconnectTimer = 0;
  private destroyed = false;
  private connectedOnce = false;

  private later(fn: () => void, ms: number): number {
    const id = window.setTimeout(() => {
      if (!this.destroyed) fn();
    }, ms);
    this.timers.push(id);
    return id;
  }

  private emit(e: NetEvent) {
    try { this.onEvent(e); } catch { /* ignore */ }
  }

  send(m: NetMsg) {
    try {
      if (this.conn && this.conn.open) this.conn.send(m);
    } catch { /* offline — ignore */ }
  }

  /** Host: room बनाओ। Code busy हो तो error 'TAKEN'। */
  async create(code: string, name: string, color: "red" | "blue"): Promise<void> {
    this.isHost = true;
    this.code = code;
    this.myName = name;
    this.myColor = color;
    await this.openPeer(roomId(code));
    this.peer!.on("connection", (c) => this.attach(c));
  }

  /** Guest: room join करो। */
  async join(code: string, name: string, color: "red" | "blue"): Promise<void> {
    this.isHost = false;
    this.code = code;
    this.myName = name;
    this.myColor = color;
    await this.openPeer(); // random id
    await this.dial();
  }

  private openPeer(id?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.peer = id ? new Peer(id) : new Peer();
      } catch {
        reject(new Error("PEER_INIT_FAIL"));
        return;
      }
      const p = this.peer;
      const to = window.setTimeout(() => reject(new Error("PEER_TIMEOUT")), 15000);
      p.on("open", () => {
        clearTimeout(to);
        p.on("disconnected", () => {
          // signaling lost — rejoin server (game link अलग है)
          try { p.reconnect(); } catch { /* ignore */ }
        });
        p.on("error", (err: { type?: string }) => {
          if (err.type === "peer-unavailable" && !this.connectedOnce && !this.isHost) {
            this.emit({ type: "fatal", message: peerErrorHi(err) });
          }
        });
        resolve();
      });
      p.on("error", (err: { type?: string }) => {
        if (err.type === "unavailable-id") {
          clearTimeout(to);
          try { p.destroy(); } catch { /* ignore */ }
          this.peer = null;
          reject(new Error("TAKEN"));
        }
      });
    });
  }

  private dial(): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = this.peer;
      if (!p) { reject(new Error("NO_PEER")); return; }
      let done = false;
      const to = window.setTimeout(() => {
        if (!done) { done = true; reject(new Error("JOIN_TIMEOUT")); }
      }, 14000);
      const onErr = (err: { type?: string }) => {
        if (!done && (err.type === "peer-unavailable")) {
          done = true;
          clearTimeout(to);
          reject(new Error("NOT_FOUND"));
        }
      };
      p.on("error", onErr);
      try {
        const c = p.connect(roomId(this.code), { reliable: true });
        c.on("open", () => {
          if (done) return;
          done = true;
          clearTimeout(to);
          this.attach(c);
          resolve();
        });
        c.on("error", () => {
          if (!done) { done = true; clearTimeout(to); reject(new Error("CONNECT_FAIL")); }
        });
      } catch {
        if (!done) { done = true; clearTimeout(to); reject(new Error("CONNECT_FAIL")); }
      }
    });
  }

  private attach(c: DataConnection) {
    // पुराना टूटा conn हो तो हटाओ
    try { this.conn?.close(); } catch { /* ignore */ }
    this.conn = c;
    c.on("data", (d) => this.onData(d as NetMsg));
    c.on("close", () => this.onLinkDown());
    c.on("iceStateChanged", (st: string) => {
      if (st === "disconnected" || st === "failed" || st === "closed") this.onLinkDown();
    });
    c.on("error", () => this.onLinkDown());
    if (c.open) this.onLinkOpen();
    else c.on("open", () => this.onLinkOpen());
  }

  private onLinkOpen() {
    this.stopReconnect();
    this.linkUp = true;
    const first = !this.connectedOnce;
    this.connectedOnce = true;
    // hello exchange
    this.send({ t: "hello", name: this.myName, color: this.myColor });
    if (first) this.emit({ type: "open" });
    else this.emit({ type: "reconnected" });
  }

  private onLinkDown() {
    if (this.destroyed || !this.linkUp) return;
    this.linkUp = false;
    this.startReconnect();
  }

  private onData(m: NetMsg) {
    if (!m || typeof m !== "object" || !("t" in m)) return;
    switch (m.t) {
      case "hello":
        this.oppName = String(m.name || "Opponent").slice(0, 14);
        this.oppColor = m.color === "blue" ? "blue" : "red";
        // hello वापस भी भेजो (ताकि दोनों को मिले)
        this.send({ t: "hello", name: this.myName, color: this.myColor });
        this.emit({ type: "opp", name: this.oppName, color: this.oppColor });
        break;
      case "ready":
        this.emit({ type: "oppReady", ready: !!m.ready });
        break;
      case "state":
        this.emit({ type: "state", s: m.s });
        break;
      case "claim":
        this.emit({ type: "claim", dmg: Number(m.dmg) || 0, head: !!m.head });
        break;
      case "rematch":
        this.emit({ type: "rematch" });
        break;
      case "ping":
        this.send({ t: "pong", ts: m.ts });
        break;
      case "pong": {
        const rtt = Date.now() - Number(m.ts);
        if (Number.isFinite(rtt) && rtt >= 0 && rtt < 10000) this.emit({ type: "pong", rtt });
        break;
      }
    }
  }

  ping() {
    this.send({ t: "ping", ts: Date.now() });
  }

  setMyColor(c: "red" | "blue") {
    this.myColor = c;
    this.send({ t: "hello", name: this.myName, color: c });
  }

  // ---- 15s reconnect ----
  private startReconnect() {
    this.stopReconnect();
    this.reconnectLeft = RECONNECT_TOTAL;
    this.emit({ type: "reconnecting", left: this.reconnectLeft });
    const tick = () => {
      if (this.destroyed || this.linkUp) return;
      this.reconnectLeft -= 1;
      if (this.reconnectLeft <= 0) {
        this.emit({ type: "timeout" });
        return;
      }
      this.emit({ type: "reconnecting", left: this.reconnectLeft });
      // guest हर 2s dial retry करे
      if (!this.isHost && this.reconnectLeft % 2 === 0) {
        try {
          const c = this.peer?.connect(roomId(this.code), { reliable: true });
          if (c) {
            c.on("open", () => this.attach(c));
            c.on("error", () => { try { c.close(); } catch { /* ignore */ } });
          }
        } catch { /* retry next tick */ }
      }
      this.reconnectTimer = window.setTimeout(tick, 1000);
    };
    this.reconnectTimer = window.setTimeout(tick, 1000);
    // guest तुरंत एक बार retry करे
    if (!this.isHost) {
      this.later(() => {
        if (!this.linkUp && !this.destroyed) {
          try {
            const c = this.peer?.connect(roomId(this.code), { reliable: true });
            if (c) {
              c.on("open", () => this.attach(c));
              c.on("error", () => { try { c.close(); } catch { /* ignore */ } });
            }
          } catch { /* ignore */ }
        }
      }, 500);
    }
  }

  private stopReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = 0;
  }

  get connected(): boolean {
    return this.linkUp && !!this.conn?.open;
  }

  destroy() {
    this.destroyed = true;
    this.stopReconnect();
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
    try { this.conn?.close(); } catch { /* ignore */ }
    try { this.peer?.destroy(); } catch { /* ignore */ }
    this.conn = null;
    this.peer = null;
    this.linkUp = false;
  }
}
