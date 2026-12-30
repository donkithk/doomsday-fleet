/* =========================================================
 * 0. 音效合成器 (Web Audio API - 8-bit Sci-Fi)
 * ========================================================= */
export const SFX = {
  ctx: null as AudioContext | null,
  muted: false,
  unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  },
  tone(freq: number, dur: number, type: OscillatorType = 'square', vol = 0.06, endFreq: number | null = null): void {
    if (this.muted || !this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), now + dur);
      }
      g.gain.setValueAtTime(vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + dur);
    } catch (_) {
      // Ignore Web Audio errors when autoplay is blocked
    }
  },
  noise(dur = 0.12, vol = 0.05): void {
    if (this.muted || !this.ctx) return;
    try {
      const len = Math.floor(this.ctx.sampleRate * dur);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol, this.ctx.currentTime);
      src.connect(g);
      g.connect(this.ctx.destination);
      src.start();
    } catch (_) {
      // Ignore Web Audio errors when autoplay is blocked
    }
  },
  click(): void { this.tone(520, 0.04, 'square', 0.03, 420); },
  laser(): void { this.tone(760 + Math.random() * 140, 0.06, 'sawtooth', 0.025, 220); },
  missile(): void { this.tone(240, 0.11, 'triangle', 0.03, 520); },
  boom(): void { this.noise(0.14, 0.045); this.tone(110, 0.15, 'square', 0.03, 35); },
  salvo(): void { this.tone(420, 0.35, 'sawtooth', 0.07, 90); this.noise(0.32, 0.06); },
  shield(): void { this.tone(330, 0.25, 'sine', 0.06, 880); setTimeout(() => this.tone(660, 0.22, 'triangle', 0.05, 990), 80); },
  pickup(): void { this.tone(520, 0.08, 'square', 0.05, 780); setTimeout(() => this.tone(780, 0.1, 'square', 0.05, 1040), 70); },
  build(): void { this.tone(300, 0.09, 'square', 0.05, 600); setTimeout(() => this.tone(600, 0.12, 'triangle', 0.05, 900), 85); },
  err(): void { this.tone(160, 0.12, 'sawtooth', 0.05, 95); }
};
