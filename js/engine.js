// 전체 흐름: 마이크 → (소리 크기 · 음성 인식) → 자막 대조 → 위치 추적 → 제 시각에 말하기
import { buildIndex, locate, timedTokens, speechShare } from './match.js';
import { Tracker } from './tracker.js';
import { SoundGate, QUIET_SEC } from './level.js';

const WIN = 8;   // 한 번에 인식하는 소리 길이(초)
const STEP = 4;  // 인식 간격(초) — 인식이 이보다 오래 걸리면 끝나는 대로 이어서 한다
const NEAR = 45; // 맞은 뒤에는 이 범위 안에서 먼저 찾는다(초)

export class Engine {
  /** pack = 꾸러미, mic = Mic, asr = Asr, speaker = Speaker */
  constructor({ pack, mic, asr, speaker, fromStart, startAt }) {
    this.pack = pack; this.mic = mic; this.asr = asr; this.speaker = speaker;
    this.index = buildIndex(pack.sync);
    this.tracker = new Tracker();
    this.gate = new SoundGate();
    this.fromStart = !!fromStart;
    this.startAt = startAt > 0 ? startAt : 0; // 처음 소리가 났을 때의 영상 시각(사진에서 읽은 재생 위치)
    this.onState = null;
    this.stats = { runs: 0, ms: 0, heard: 0, matched: 0 };
    this._levels = []; this._started = false; this._timers = [];
    speaker.setCues(pack.speak);
  }

  start() {
    this.mic.onLevel = (rms, t) => this._level(rms, t);
    this._timers.push(setInterval(() => this._listen(), 500));
    this._timers.push(setInterval(() => this._tick(), 100));
  }

  stop() {
    this._timers.forEach(clearInterval);
    this._timers = [];
    this.mic.onLevel = null;
    this.speaker.hush();
  }

  _level(rms, t) {
    // '처음부터 봅니다': 켠 직후 1.5초의 방 소리를 재 두고, 그보다 뚜렷이 큰 첫 소리를 영상 0초로 임시로 잡는다
    if (this.fromStart && !this._started) {
      this._levels.push(rms);
      if (this._levels.length > 3) {
        const base = Math.max(1e-5, Math.min(...this._levels.slice(0, 3)));
        if (rms > base * 3) { this._started = true; this.tracker.assume(t - 0.5, this.startAt); }
      }
    }
    const ev = this.gate.push(rms);
    if (ev === 'silent') {
      const at = t - QUIET_SEC;
      const m = this.tracker.media(at);
      this.tracker.silence(at, m != null && speechShare(this.pack.sync, m, m + QUIET_SEC) > 0.5);
    } else if (ev === 'sound') this.tracker.sound(t - 0.5);
  }

  async _listen() {
    if (this.asr.busy || this.gate.silent) return;
    const got = this.mic.last(WIN);
    if (!got) return;
    if (this._lastEnd != null && got.end - this._lastEnd < STEP) return;
    this._lastEnd = got.end;
    let res;
    try { res = await this.asr.run(got.audio, this.pack.lang || undefined); }
    catch (e) { this.error = e.message; return; }
    this.stats.runs++; this.stats.ms = res.ms;
    const base = got.end - WIN;
    const heard = timedTokens(res.chunks, base, WIN);
    this.stats.heard = heard.length;
    const t = this.tracker;
    const center = t.delta != null && t.state === 'locked' ? got.end - WIN / 2 - t.delta : null;
    let r = center != null ? locate(this.index, heard, { center, radius: NEAR }) : null;
    if (!r) r = locate(this.index, heard);
    const near = r && center != null && Math.abs(r.media - center) <= NEAR;
    if (r) t.observe({ wall: got.end, delta: r.delta, strong: r.strong, local: near });
    if (!r || (center != null && !near)) t.miss(got.end, heard.length);
    this.stats.matched = r ? r.matched : 0;
  }

  _tick() {
    const now = this.mic.now();
    const t = this.tracker;
    t.tick(now);
    const media = t.media(now);
    this.speaker.tick(media, t.speaking, now);
    this.onState && this.onState({ state: t.state, tentative: !!t.tentative, media, delta: t.delta, stats: this.stats, quiet: this.gate.silent });
  }
}
