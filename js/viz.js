// 재생 화면 가운데의 원형 소리 그림. 마이크 소리에 맞춰 살아 움직이고, 상태에 따라 빛깔이 바뀐다.
const COLORS = {
  idle: [245, 242, 234],
  search: [255, 181, 71],
  locked: [95, 227, 166],
  hold: [255, 107, 94],
};
const N = 96; // 막대 개수

export class Viz {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.state = 'idle';
    this.analyser = null;
    this.bins = null;
    this.amp = new Float32Array(N);
    this.col = [...COLORS.idle];
    this.t0 = performance.now();
    this.run = false;
  }

  setState(s) { this.state = COLORS[s] ? s : 'idle'; }
  setAnalyser(a) { this.analyser = a; this.bins = a ? new Uint8Array(a.frequencyBinCount) : null; }

  start() {
    if (this.run) return;
    this.run = true;
    const loop = () => { if (!this.run) return; this.draw(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  stop() { this.run = false; }

  draw() {
    const { c, g } = this;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = c.clientWidth, h = c.clientHeight;
    if (!w) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const t = (performance.now() - this.t0) / 1000;
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2;
    const r0 = R * 0.6, maxLen = R * 0.34;

    // 빛깔은 부드럽게 넘어간다
    const target = COLORS[this.state];
    for (let k = 0; k < 3; k++) this.col[k] += (target[k] - this.col[k]) * 0.08;
    const rgb = this.col.map(Math.round).join(',');

    // 소리 크기 → 막대
    if (this.analyser) this.analyser.getByteFrequencyData(this.bins);
    for (let i = 0; i < N; i++) {
      let v;
      if (this.analyser) {
        const half = i < N / 2 ? i : N - 1 - i; // 좌우가 같게
        const b = 2 + Math.floor((half / (N / 2)) * (this.bins.length * 0.55));
        v = Math.pow(this.bins[b] / 255, 1.6);
      } else {
        v = 0.1 + 0.07 * Math.sin(t * 1.3 + i * 0.4) + 0.05 * Math.sin(t * 0.7 - i * 0.21); // 쉬는 숨
      }
      this.amp[i] += (v - this.amp[i]) * (v > this.amp[i] ? 0.45 : 0.12);
    }

    // 안쪽 빛
    const glow = g.createRadialGradient(cx, cy, r0 * 0.2, cx, cy, R);
    glow.addColorStop(0, `rgba(${rgb},.10)`);
    glow.addColorStop(0.62, `rgba(${rgb},.05)`);
    glow.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = glow;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();

    // 안쪽 원판
    const disc = g.createLinearGradient(0, cy - r0, 0, cy + r0);
    disc.addColorStop(0, 'rgba(255,255,255,.07)');
    disc.addColorStop(1, 'rgba(255,255,255,.015)');
    g.fillStyle = disc;
    g.beginPath(); g.arc(cx, cy, r0 - 9, 0, Math.PI * 2); g.fill();
    g.strokeStyle = `rgba(${rgb},.28)`; g.lineWidth = 1;
    g.beginPath(); g.arc(cx, cy, r0 - 9, 0, Math.PI * 2); g.stroke();

    // 막대
    g.lineCap = 'round';
    g.lineWidth = Math.max(2, (2 * Math.PI * r0) / N * 0.42);
    const sweep = this.state === 'search' ? (t * 1.6) % (Math.PI * 2) : null;
    const dim = this.state === 'hold' ? 0.45 : 1;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2 - Math.PI / 2;
      const len = 3 + this.amp[i] * maxLen;
      let alpha = (0.28 + this.amp[i] * 0.72) * dim;
      if (sweep != null) { // 찾는 중: 한 바퀴 도는 불빛
        let d = (a + Math.PI / 2 - sweep) % (Math.PI * 2); if (d < 0) d += Math.PI * 2;
        alpha = Math.min(1, alpha * 0.55 + Math.max(0, 1 - d / 1.4) * 0.8);
      }
      g.strokeStyle = `rgba(${rgb},${alpha.toFixed(3)})`;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      g.stroke();
    }
  }
}
