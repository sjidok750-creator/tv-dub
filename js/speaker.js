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
  }

  setCues(cues) { this.cues = cues; this.next = 0; this.lastMedia = null; }

  pickVoice() {
    const vs = (window.speechSynthesis ? speechSynthesis.getVoices() : []).filter((v) => /^ko/i.test(v.lang));
    const score = (v) => (/premium|enhanced|natural|neural|고급|향상/i.test(v.name) ? 2 : 0) + (v.localService ? 0 : 1);
    this.voice = vs.sort((a, b) => score(b) - score(a))[0] || null;
    return this.voice;
  }

  /** 사용자가 누른 순간에 한 번 불러 둔다 — 아이폰은 누름 없이 시작한 말을 막는다. */
  warmup() {
    if (!window.speechSynthesis) return;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
    this.pickVoice();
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
    speechSynthesis.cancel(); // 앞 줄이 아직 안 끝났으면 끊고 제 시각을 지킨다
    const u = new SpeechSynthesisUtterance(c.ko);
    u.lang = 'ko-KR';
    if (this.voice) u.voice = this.voice;
    u.rate = rate;
    speechSynthesis.speak(u);
  }
}
