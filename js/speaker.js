// 한국어 대사를 제 시각에 말한다. 화면 자막도 여기서 알린다.
//
// 목소리는 구글 번역의 '읽어 주기' 소리를 일반 소리 재생(<audio>)으로 튼다.
// 기기에 든 목소리(speechSynthesis)는 아이폰에서 말하는 동안 마이크를 끊어 버려 TV 소리를 못 듣게 되므로,
// 구글 소리를 못 받을 때의 예비로만 쓴다.
import { sayTime } from './cues.js?v=36';

const LEAD = 0.15;  // 소리가 실제로 나오기까지 걸리는 시간만큼 미리 건다(초)
const LATE = 1.2;   // 이보다 늦었으면 그 줄은 건너뛴다(초)
const AHEAD = 3;    // 몇 줄 앞까지 소리를 미리 받아 두는가
const MAXLEN = 180; // 한 번에 읽어 달라고 할 수 있는 글 길이

const ttsUrl = (text) => {
  const base = localStorage.getItem('tvdub.ttsapi') || 'https://translate.google.com/translate_tts';
  return `${base}?ie=UTF-8&client=tw-ob&tl=ko&q=${encodeURIComponent(text)}`;
};

// 긴 글은 문장부호에서 끊어 여러 토막으로
export function splitForTts(text) {
  const t = String(text).trim();
  if (t.length <= MAXLEN) return [t];
  const out = [];
  let cur = '';
  for (const piece of t.split(/(?<=[.?!,…])\s+|\s+(?=[-–—])/)) {
    if ((cur + ' ' + piece).trim().length > MAXLEN && cur) { out.push(cur.trim()); cur = piece; }
    else cur = (cur + ' ' + piece).trim();
  }
  if (cur) out.push(cur.trim());
  return out.flatMap((s) => (s.length <= MAXLEN ? [s] : s.match(new RegExp(`.{1,${MAXLEN}}`, 'g'))));
}

// 아주 짧은 무음 — 사용자가 누른 순간에 소리 재생 칸을 깨워 두는 데 쓴다
function silentClip() {
  const n = 400, b = new Uint8Array(44 + n);
  const dv = new DataView(b.buffer);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); w(36, 'data'); dv.setUint32(40, n, true);
  b.fill(128, 44);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

export class Speaker {
  constructor() {
    this.cues = [];
    this.next = 0;
    this.lastMedia = null;
    this.lastWall = null;
    this.rate = 1;       // 사용자가 고른 빠르기 배수
    this.sound = true;   // false 면 자막만
    this.shift = 0;      // 통역을 앞당기거나(−) 늦춘다(+) (초)
    this.onLine = null;  // (cue | null)
    this.log = [];       // 시험·점검용: {i, media, wall, rate}
    this.started = 0;    // 실제로 소리가 나기 시작한 말의 수
    this.lastError = ''; // 목소리 오류
    this.fails = 0;      // 구글 소리를 못 받은 횟수(연속)
    this.mode = 'google';// 'google' 또는 'device'(예비: 기기 목소리)
    this.voice = null;
    this._keep = [];
    // 소리 재생 칸 여러 개를 돌려 가며 쓴다(다음 줄들을 미리 받아 두려고)
    this.slots = [];
    if (typeof Audio !== 'undefined') {
      for (let k = 0; k < AHEAD + 1; k++) {
        const el = new Audio();
        el.preload = 'auto';
        el.playsInline = true;
        el.addEventListener('playing', () => { if (el._counts) { this.started++; el._counts = false; this.fails = 0; } });
        this.slots.push({ el, i: -1, part: 0, parts: [] });
      }
    }
    this.playing = null; // 지금 말하고 있는 칸
  }

  setCues(cues) {
    this.cues = cues; this.next = 0; this.lastMedia = null;
    for (const s of this.slots) { s.i = -1; s.parts = []; }
  }

  pickVoice() {
    const vs = (window.speechSynthesis ? speechSynthesis.getVoices() : []).filter((v) => /^ko/i.test(v.lang));
    const score = (v) => (/premium|enhanced|natural|neural|고급|향상/i.test(v.name) ? 2 : 0) + (v.localService ? 0 : 1);
    this.voice = vs.sort((a, b) => score(b) - score(a))[0] || null;
    return this.voice;
  }

  /**
   * 사용자가 누른 순간에 부른다: 소리 재생 칸을 모두 깨우고 "통역을 시작합니다"라고 말한다.
   * 그 말이 끝나면(또는 4초가 지나면) 풀리는 약속을 돌려준다 — 마이크는 이 말이 끝난 뒤에 켠다.
   */
  warmup() {
    if (!this.slots.length) return Promise.resolve();
    const clip = silentClip();
    for (const s of this.slots.slice(1)) { // 누름이 살아 있을 때 한 번씩 틀어 두면, 그 뒤로는 누름 없이도 틀 수 있다
      s.el.src = clip;
      const p = s.el.play();
      if (p && p.catch) p.catch(() => {});
    }
    if (!this.sound) { this.slots[0].el.src = clip; const p = this.slots[0].el.play(); if (p && p.catch) p.catch(() => {}); return Promise.resolve(); }
    return new Promise((done) => {
      const el = this.slots[0].el;
      let over = false;
      const end = () => { if (over) return; over = true; clearTimeout(timer); el.removeEventListener('ended', end); el.removeEventListener('error', fail); done(); };
      const fail = () => { this._device('통역을 시작합니다.', 1); end(); };
      const timer = setTimeout(end, 4500);
      el.addEventListener('ended', end); el.addEventListener('error', fail);
      el._counts = true;
      el.src = ttsUrl('통역을 시작합니다.');
      el.playbackRate = 1;
      const p = el.play();
      if (p && p.catch) p.catch(() => { setTimeout(end, 300); });
    });
  }

  /** 앱이 지금 제 목소리로 말하고 있는가(끝난 직후 0.4초까지 포함) */
  busy() {
    const on = this.slots.some((s) => !s.el.paused && !s.el.ended && s.el.currentTime > 0 && s.el._voice)
      || (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending));
    if (on) { this._spokeAt = performance.now(); return true; }
    return this._spokeAt != null && performance.now() - this._spokeAt < 400;
  }

  _point(media) { // media 뒤에 시작하는 첫 줄로 바늘을 옮긴다
    let lo = 0, hi = this.cues.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.cues[m].start < media - 0.3) lo = m + 1; else hi = m; }
    this.next = lo;
  }

  hush() {
    for (const s of this.slots) { try { s.el.pause(); } catch { /* 이미 멈춤 */ } }
    this.playing = null;
    if (window.speechSynthesis) speechSynthesis.cancel();
    this.onLine && this.onLine(null);
  }

  // 앞으로 말할 줄들의 소리를 미리 받아 둔다
  _preload() {
    if (!this.sound || this.mode !== 'google') return;
    const want = [];
    for (let i = this.next; i < this.cues.length && want.length < AHEAD; i++) if (this.cues[i].ko) want.push(i);
    for (const i of want) {
      if (this.slots.some((s) => s.i === i)) continue;
      const free = this.slots.find((s) => s !== this.playing && !want.includes(s.i));
      if (!free) break;
      free.i = i; free.part = 0; free.parts = splitForTts(this.cues[i].ko);
      free.el._voice = false;
      free.el.src = ttsUrl(free.parts[0]);
      try { free.el.load(); } catch { /* 일부 브라우저는 src 만 바꿔도 받는다 */ }
    }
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
    this._preload();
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
    const held = this.slots.find((s) => s.i === i);
    const known = held && isFinite(held.el.duration) && held.el.duration > 0 && held.parts.length === 1 ? held.el.duration : sayTime(c.ko);
    const fit = Math.min(1.8, Math.max(1, known / slot)); // 칸에 안 들어가면 그만큼 빨리
    const rate = Math.min(2, fit * this.rate);
    this.log.push({ i, media: +media.toFixed(2), start: c.start, wall: +wall.toFixed(2), rate: +rate.toFixed(2) });
    this.onLine && this.onLine(c);
    if (!this.sound) return;
    if (this.mode !== 'google' || !this.slots.length) { this._device(c.ko, rate); return; }
    // 앞 줄이 아직 안 끝났으면 끊고 제 시각을 지킨다
    if (this.playing && this.playing !== held) { try { this.playing.el.pause(); } catch { /* 이미 멈춤 */ } }
    const s = held || this.slots.find((x) => x !== this.playing) || this.slots[0];
    if (!held) { s.i = i; s.part = 0; s.parts = splitForTts(c.ko); s.el.src = ttsUrl(s.parts[0]); }
    this.playing = s;
    this._play(s, rate, c.ko);
  }

  // 한 칸의 소리를 튼다. 긴 줄은 토막이 끝날 때마다 다음 토막으로. 못 틀면 기기 목소리로 대신한다.
  _play(s, rate, wholeText) {
    const el = s.el;
    el._voice = true; el._counts = true;
    el.playbackRate = rate;
    el.onended = () => {
      if (this.playing !== s) return;
      if (s.part + 1 < s.parts.length) { s.part++; el.src = ttsUrl(s.parts[s.part]); this._play(s, rate, wholeText); }
      else { this.playing = null; s.i = -1; }
    };
    el.onerror = () => { if (this.playing === s) this._failed(wholeText, rate, '소리를 받지 못함'); };
    const p = el.play();
    if (p && p.catch) p.catch((e) => { if (this.playing === s && e && e.name !== 'AbortError') this._failed(wholeText, rate, e.name || '재생 거절'); });
    el.playbackRate = rate; // 일부 브라우저는 틀기 시작할 때 빠르기를 되돌린다
  }

  _failed(text, rate, why) {
    this.playing = null;
    this.lastError = why;
    if (++this.fails >= 3) this.mode = 'device'; // 구글 소리가 계속 안 되면 기기 목소리로 넘어간다
    this._device(text, rate);
  }

  // 예비: 기기 목소리. 아이폰에서 안전하게 — 멈춘 상태를 풀고, 앞말을 끊었으면 조금 뒤에 새 말을 건다
  _device(text, rate, volume = 1) {
    if (!window.speechSynthesis) return null;
    if (!this.voice) this.pickVoice();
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
}
