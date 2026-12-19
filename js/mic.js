// 마이크 소리를 16 kHz 모노로 받아 최근 30초를 쥐고 있는다.
// 시각의 기준은 '받은 표본 수'다 — 타이머가 밀려도 소리의 시각은 정확하다.

const SR = 16000;
const KEEP = 30 * SR;
const BLOCK = SR / 2; // 0.5초마다 소리 크기를 알린다

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('tvdub-tap', Tap);
`;

export class Mic {
  constructor() {
    this.ring = new Float32Array(KEEP);
    this.total = 0;          // 지금까지 받은 16 kHz 표본 수
    this.lastAt = 0;         // 마지막 토막이 온 때(performance.now)
    this.onLevel = null;     // (rms, 끝 시각)
    this._acc = 0; this._accN = 0;
    this._frac = 0; this._prev = 0;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    const AC = window.AudioContext || window.webkitAudioContext;
    // 16 kHz 로 바로 받기를 먼저 해 보고, 안 되는 브라우저는 기본 속도로 받아 여기서 낮춘다
    let src;
    try {
      this.ctx = new AC({ sampleRate: SR });
      src = this.ctx.createMediaStreamSource(this.stream);
    } catch {
      try { this.ctx && this.ctx.close(); } catch { /* 닫을 것이 없음 */ }
      this.ctx = new AC();
      src = this.ctx.createMediaStreamSource(this.stream);
    }
    // 기기가 '화면을 눌러야 소리 장치를 켠다'고 버티면 한없이 기다리지 않는다
    await Promise.race([this.ctx.resume(), new Promise((ok) => setTimeout(ok, 1500))]);
    if (this.ctx.state !== 'running') { this.stop(); const e = new Error('소리 장치를 켜려면 화면을 한 번 눌러야 합니다.'); e.needTap = true; throw e; }
    this.step = this.ctx.sampleRate / SR; // 들어오는 표본 몇 개가 16 kHz 표본 하나인가
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await this.ctx.audioWorklet.addModule(url);
    this.node = new AudioWorkletNode(this.ctx, 'tvdub-tap');
    this.node.port.onmessage = (e) => this._push(e.data);
    this.analyser = this.ctx.createAnalyser(); // 화면의 소리 그림용
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.55;
    src.connect(this.analyser);
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(this.node).connect(mute).connect(this.ctx.destination);
  }

  stop() {
    try { this.node && this.node.disconnect(); } catch { /* 이미 끊김 */ }
    this.stream && this.stream.getTracks().forEach((t) => t.stop());
    this.ctx && this.ctx.close();
  }

  _write(v) {
    this.ring[this.total % KEEP] = v;
    this.total++;
    this._acc += v * v;
    if (++this._accN === BLOCK) {
      const r = Math.sqrt(this._acc / BLOCK);
      this._acc = 0; this._accN = 0;
      if (this.onLevel) this.onLevel(r, this.total / SR);
    }
  }

  _push(f) {
    this.lastAt = performance.now();
    if (this.step === 1) { for (let i = 0; i < f.length; i++) this._write(f[i]); return; }
    // 선형 보간으로 16 kHz 로 낮춘다
    let pos = this._frac;
    while (pos < f.length) {
      const i = Math.floor(pos), a = i > 0 ? f[i - 1] : this._prev, b = f[i];
      this._write(a + (b - a) * (pos - i));
      pos += this.step;
    }
    this._frac = pos - f.length;
    this._prev = f[f.length - 1];
  }

  /** 지금 시각(초) — 소리 기준 */
  now() {
    const extra = this.lastAt ? Math.min(0.25, (performance.now() - this.lastAt) / 1000) : 0;
    return this.total / SR + extra;
  }

  /** 최근 sec 초의 소리와 그 끝 시각. 아직 그만큼 안 모였으면 null */
  last(sec) {
    const n = sec * SR;
    if (this.total < n) return null;
    const out = new Float32Array(n);
    const end = this.total;
    for (let i = 0; i < n; i++) out[i] = this.ring[(end - n + i) % KEEP];
    return { audio: out, end: end / SR };
  }
}
