// 한국어 대사를 제 시각에 말한다(기기에 든 한국어 목소리). 화면 자막도 여기서 알린다.
import { sayTime } from './cues.js';

const LEAD = 0.15;  // 목소리가 실제로 나오기까지 걸리는 시간만큼 미리 건다(초)
const LATE = 1.2;   // 이보다 늦었으면 그 줄은 건너뛴다(초)

export class Speaker {
  constructor() {
    this.cues = [];
    this.next = 0;
    this.lastMedia = null;
    this.lastWall = null;
    this.voice = null;
    this.rate = 1;       // 사용자가 고른 빠르기 배수
    this.sound = true;   // false 면 자막만
    this.shift = 0;      // 통역을 앞당기거나(−) 늦춘다(+) (초)
    this.onLine = null;  // (cue | null)
    this.log = [];       // 시험·점검용: {i, media, wall, rate}
    this.started = 0;    // 실제로 소리가 나기 시작한 말의 수
    this.lastError = ''; // 목소리 오류
    this._keep = [];
  }

  setCues(cues) { this.cues = cues; this.next = 0; this.lastMedia = null; }

  pickVoice() {
    const vs = (window.speechSynthesis ? speechSynthesis.getVoices() : []).filter((v) => /^ko/i.test(v.lang));
    const score = (v) => (/premium|enhanced|natural|neural|고급|향상/i.test(v.name) ? 2 : 0) + (v.localService ? 0 : 1);
    this.voice = vs.sort((a, b) => score(b) - score(a))[0] || null;
    return this.voice;
  }

  /** 사용자가 누른 순간에 한 번 불러 둔다 — 아이폰은 누름 없이 시작한 말을 막는다. */
  /** 그 말이 끝나면(또는 4초가 지나면) 풀리는 약속을 돌려준다 — 마이크는 이 말이 끝난 뒤에 켠다. */
  warmup() {
    if (!window.speechSynthesis) return Promise.resolve();
    this.pickVoice();
    // 들리는 말로 깨운다 — 목소리가 실제로 나오는지 바로 알 수 있고, 아이폰은 빈 말로는 깨워지지 않을 때가 있다
    return new Promise((done) => {
      const timer = setTimeout(done, 4000);
      const before = this.started;
      const u = this._speak(this.sound ? '통역을 시작합니다.' : ' ', 1, this.sound ? 1 : 0);
      setTimeout(() => { if (this.started === before) done(); }, 1500); // 기기가 막아서 말이 시작도 안 됐으면 오래 기다리지 않는다
      const end = () => { clearTimeout(timer); done(); };
      u.addEventListener('end', end); u.addEventListener('error', end);
    });
  }

  /** 앱이 지금 제 목소리로 말하고 있는가(끝난 직후 0.4초까지 포함) */
  busy() {
    if (!window.speechSynthesis) return false;
    if (speechSynthesis.speaking || speechSynthesis.pending) { this._spokeAt = performance.now(); return true; }
    return this._spokeAt != null && performance.now() - this._spokeAt < 400;
  }

  // 아이폰에서 안전하게 말하기: 멈춘 상태를 풀고, 앞말을 끊었으면 조금 뒤에 새 말을 건다(끊자마자 걸면 새 말이 사라진다)
  _speak(text, rate, volume = 1) {
    const ss = speechSynthesis;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR';
    if (this.voice) u.voice = this.voice;
    u.rate = rate; u.volume = volume;
    u.onstart = () => { this.started++; };
    u.onerror = (e) => { if (e.error !== 'interrupted' && e.error !== 'canceled') this.lastError = e.error || '알 수 없음'; };
    this._keep.push(u); if (this._keep.length > 6) this._keep.shift(); // 말하는 도중에 치워지지 않게 쥐고 있는다
    const go = () => { try { ss.resume(); ss.speak(u); } catch (e) { this.lastError = String(e.message || e); } };
    if (ss.speaking || ss.pending) { ss.cancel(); setTimeout(go, 90); } else go();
    return u;
  }

  _point(media) { // media 뒤에 시작하는 첫 줄로 바늘을 옮긴다
    let lo = 0, hi = this.cues.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.cues[m].start < media - 0.3) lo = m + 1; else hi = m; }
    this.next = lo;
  }

  hush() {
    if (window.speechSynthesis) speechSynthesis.cancel();
    this.onLine && this.onLine(null);
  }

  /** 0.1초마다 부른다. media = 지금 영상 시각(모르면 null), ok = 말해도 되는가, wall = 지금 시각 */
  tick(media, ok, wall) {
    if (media == null || !ok) {
      if (this.lastMedia != null) this.hush();
      this.lastMedia = null;
      return;
    }
    const m = media - this.shift;
    const jumped = this.lastMedia == null || Math.abs((m - this.lastMedia) - (wall - this.lastWall)) > 1;
    if (jumped) { if (this.lastMedia != null) this.hush(); this._point(m); }
    this.lastMedia = m; this.lastWall = wall;
    while (this.next < this.cues.length && this.cues[this.next].start <= m + LEAD) {
      const i = this.next++;
      const c = this.cues[i];
      if (m - c.start > LATE || !c.ko) continue;
      this._say(c, i, m, wall);
    }
  }

  _say(c, i, media, wall) {
    const nextStart = i + 1 < this.cues.length ? this.cues[i + 1].start : c.end + 1;
    const slot = Math.max(0.6, Math.max(c.end, nextStart) - c.start);
    const fit = Math.min(1.8, Math.max(1, sayTime(c.ko) / slot)); // 칸에 안 들어가면 그만큼 빨리
    const rate = Math.min(2, fit * this.rate);
    this.log.push({ i, media: +media.toFixed(2), start: c.start, wall: +wall.toFixed(2), rate: +rate.toFixed(2) });
    this.onLine && this.onLine(c);
    if (!this.sound || !window.speechSynthesis) return;
    this._speak(c.ko, rate); // 앞 줄이 아직 안 끝났으면 끊고 제 시각을 지킨다
  }
}
