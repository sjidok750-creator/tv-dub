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

/**
 * 소리를 16 kHz 로 낮추는 거름 장치.
 * 그냥 건너뛰거나 평균만 내면 높은 소리가 낮은 소리로 접혀 들어와 말소리가 흐려진다(알아듣기·통역이 나빠진다).
 * 그래서 6.8 kHz 위를 먼저 깎아 낸 뒤(창 씌운 sinc 거름, 95칸) 낮춘다.
 */
export class Decimator {
  constructor(rateIn, rateOut = SR) {
    this.step = rateIn / rateOut;
    const N = 95, fc = 6800 / rateIn;
    const h = new Float32Array(N);
    let sum = 0;
    for (let n = 0; n < N; n++) {
      const m = n - (N - 1) / 2;
      const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
      const win = 0.42 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1)) + 0.08 * Math.cos((4 * Math.PI * n) / (N - 1)); // 블랙먼 창
      h[n] = sinc * win; sum += h[n];
    }
    for (let n = 0; n < N; n++) h[n] /= sum;
    this.h = h; this.N = N;
    this.hist = new Float32Array(N);
    this.w = 0; this.pos = 0;
  }

  /** 들어온 표본들을 넣고, 16 kHz 표본이 나올 때마다 out(값)을 부른다 */
  push(f, out) {
    const { h, N, hist, step } = this;
    for (let i = 0; i < f.length; i++) {
      hist[this.w] = f[i];
      this.w = (this.w + 1) % N;
      this.pos += 1;
      if (this.pos >= step) {
        this.pos -= step;
        let y = 0, k = this.w; // hist[w] 가 가장 오래된 표본
        for (let n = 0; n < N; n++) { y += h[n] * hist[k]; k = k + 1 === N ? 0 : k + 1; }
        out(y);
      }
    }
  }
}

/** 큰 소리가 깨지지 않게 부드럽게 누른다(작은 소리는 거의 그대로) */
export const soften = (x) => Math.tanh(x);

export class Mic {
  constructor() {
    this.ring = new Float32Array(KEEP);
    this.total = 0;          // 지금까지 받은 16 kHz 표본 수
    this.lastAt = 0;         // 마지막 토막이 온 때(performance.now)
    this.onLevel = null;     // (rms, 끝 시각)
    this._acc = 0; this._accN = 0;
    this._dec = null;        // 16 kHz 로 낮추는 거름 장치(처음 소리가 올 때 만든다)
    this._put = (v) => this._write(v);
    this.B0 = null;     // 실제 시계와 표본 시계의 처음 차이
    this.slip = 0;       // 그 뒤로 빠진 표본만큼의 시간(초)
    this.gapSample = 0;  // 마지막으로 끊겼던 자리(표본 번호)
    this.gaps = 0;       // 끊긴 횟수
    this.onChunk = null; // (Int16Array 640개 = 0.04초)
    this._pcm = new Int16Array(SR / 25); this._pcmN = 0; // 구글 권고(20~40 ms)대로 0.04초씩 — 모아 두는 시간만큼 통역이 늦어진다
    this.auto = 1;       // 바로 통역으로 보낼 때 소리를 키우는 배수
  }

  /**
   * cancelEcho = 이 기기가 스스로 내는 소리(통역 음성)를 마이크 소리에서 지워 달라고 한다.
   * 바로 통역에서 쓴다 — 지우지 않으면 통역 소리를 다시 듣고 또 통역하는 고리가 생긴다.
   */
  async start({ cancelEcho = false } = {}) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: cancelEcho
        ? { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 }
        : { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    this.maxAuto = cancelEcho ? 4 : 12; // 기기가 이미 소리를 키워 주면 여기서는 조금만 더 키운다
    const AC = window.AudioContext || window.webkitAudioContext;
    // 소리 장치의 속도를 바꾸라고 요구하지 않는다 — 기기 기본 속도(보통 48 kHz)로 받아 여기서 16 kHz 로 낮춘다.
    // (아이폰은 16 kHz 로 맞춘 장치에 마이크를 물리면 소리가 비거나 깨져 들어올 수 있다.)
    this.ctx = new AC();
    const src = this.ctx.createMediaStreamSource(this.stream);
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
    if (this.onChunk) { // 바로 통역용: 0.04초(640표본)씩 16비트로 모아 넘긴다. 멀리서 들리는 TV 소리는 작으니 알맞게 키운다
      this._pcm[this._pcmN++] = Math.round(soften(v * this.auto) * 32767); // 키운 소리가 깨지지 않게 부드럽게 누른다
      if (this._pcmN === this._pcm.length) { this.onChunk(this._pcm.slice(0)); this._pcmN = 0; }
    }
    this._acc += v * v;
    if (++this._accN === BLOCK) {
      const r = Math.sqrt(this._acc / BLOCK);
      // 소리 크기에 맞춰 키우는 배수를 천천히 바꾼다(1~12배, 평소 크기가 0.06 쯤 되게).
      // 조용한 틈에는 배수를 올리지 않는다 — 올리면 잡음만 커지고, 말이 다시 시작될 때 첫마디가 뭉개진다.
      if (r > 0.002) this.auto = this.auto * 0.8 + Math.max(1, Math.min(this.maxAuto || 12, 0.06 / r)) * 0.2;
      this._acc = 0; this._accN = 0;
      if (this.onLevel) this.onLevel(r, this.total / SR + this.slip);
    }
  }

  _push(f) {
    this.lastAt = performance.now();
    if (this.step === 1) { for (let i = 0; i < f.length; i++) this._write(f[i]); this._sync(); return; }
    // 16 kHz 로 낮춘다(높은 소리를 먼저 깎아 낸 뒤 — Decimator)
    if (!this._dec) this._dec = new Decimator(this.ctx.sampleRate);
    this._dec.push(f, this._put);
    this._sync();
  }

  // 시계는 실제 시간으로 간다. 마이크 소리가 잠깐 끊겨(다른 소리가 끼어들 때 등) 표본이 빠지면,
  // 빠진 만큼(slip)을 더해 '그 표본이 실제로 들린 때'를 맞춘다. 끊긴 자리(gapSample)를 걸친 소리는 시각을 믿지 않는다.
  _sync() {
    const b = performance.now() / 1000 - this.total / SR;
    if (this.B0 == null) { this.B0 = b; return; }
    const slipNow = b - this.B0;
    if (slipNow - this.slip > 0.35) { this.slip = slipNow; this.gapSample = this.total; this.gaps++; }
    else this.slip += (slipNow - this.slip) * 0.02;
  }

  /** 지금 시각(초) — 소리 기준 */
  now() {
    if (this.B0 == null) return 0;
    return performance.now() / 1000 - this.B0; // 실제 시간 — 마이크 소리가 잠깐 끊겨도 시계는 멈추지 않는다
  }

  /** 최근 sec 초의 소리와 그 끝 시각. 아직 그만큼 안 모였으면 null */
  last(sec) {
    const n = sec * SR;
    if (this.total < n) return null;
    const out = new Float32Array(n);
    const end = this.total;
    for (let i = 0; i < n; i++) out[i] = this.ring[(end - n + i) % KEEP];
    // clean = 이 구간 안에 끊긴 자리가 없다(있으면 낱말 시각을 믿을 수 없다)
    return { audio: out, end: end / SR + this.slip, clean: end - n >= this.gapSample };
  }
}
