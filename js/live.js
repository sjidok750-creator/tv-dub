// 바로 통역: 들리는 소리를 그대로 구글의 통역 전용 모델(gemini-4-live-translate, 무료 등급)에 흘려보내고,
// 돌아오는 한국어 음성을 곧바로 튼다. 미리 준비할 것이 없다.
// 주고받는 형식은 2026-12-19 공식 문서(aistudio.google.com/docs/live-api/live-translate)의 WebSocket 보기 그대로다.

import { keepAwake } from './awake.js';

const WS_URL ='wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
export const LIVE_MODEL = 'gemini-4-live-translate';
const OUT_RATE = 24000; // 돌아오는 음성: 24 kHz 16비트 모노

// 통역 말투 안내(목표 언어로 써야 하고, 통역 방식만 일러 줄 수 있다)
// 판 28 의 '간결하게'는 홀로 있어 '낱말을 빽빽이 옮겨라'로 읽혀 직역을 부추겼다.
// 판 31: 짧게 하라는 말을 의역과 묶는다 — 뜻을 살려 원래 말보다 길지 않게(영상 속도를 따라가게). 말 빠르기 지시는 뺐다.
const GUIDE = [
  '영화, 드라마, 예능, 뉴스, 유튜브 영상의 말을 한국어로 동시통역합니다.',
  '낱말을 하나하나 옮기지 말고, 맥락에서 말하는 사람이 전하려는 뜻과 감정을 살려 한국 사람이 실제로 쓰는 말로 의역하세요.',
  '영상의 속도를 따라갈 수 있게, 핵심 뜻만 살려 원래 말보다 길지 않은 짧은 한국어로 옮기고 설명을 덧붙이지 마세요.',
  '관용구, 농담, 말장난은 같은 느낌을 주는 한국어 표현으로 바꾸세요.',
  '친한 사이의 대화는 반말로, 강연·뉴스·해설은 존댓말로 옮기세요.',
  '사람 이름과 고유 명사는 한국에서 널리 쓰는 표기를 따르세요.',
].join(' ');

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const WHY = [
  [/api key not valid|api_key_invalid|invalid api key|unauthenticated/i, '구글 키가 맞지 않습니다. 설정에서 구글 키를 다시 붙여 넣어 주세요.', 'badKey'],
  [/quota|resource_exhausted|rate limit/i, '오늘 무료 통역 한도를 다 썼거나 잠깐 몰렸습니다. 잠시 뒤 다시 해 주세요.', 'quota'],
  [/not found|not supported|permission/i, '이 구글 키로는 통역 모델을 쓸 수 없습니다.', 'denied'],
];

export class LiveDub {
  /** key = 구글 키, mic = 켜진 Mic, title = 보고 있는 작품(알면) */
  constructor({ key, mic, title = '', mount = null, voice = '' }) {
    this.key = key; this.mic = mic; this.title = title;
    this.voice = voice;    // 정해 둔 목소리 이름(비우면 말하는 사람의 목소리를 그때그때 따라 한다 — 오래 쓰면 흔들릴 수 있다)
    this.mount = mount;    // 작은 화면(영상 칸)을 보여 줄 자리
    this.onState = null;   // ('connecting' | 'listening' | 'speaking' | 'reconnecting')
    this.onText = null;    // ({ko, src})
    this.onError = null;   // (글, 종류)
    this.running = false;
    this.ws = null;        // 지금 쓰는 연결
    this.ready = false;    // 설정이 끝나 소리를 보내도 되는가
    this.sent = 0;         // 보낸 소리 토막 수
    this.got = 0;          // 받은 음성 토막 수
    this.played = 0;       // 튼 음성 길이(초)
    this.reconnects = 0;
    this.ko = ''; this.src = '';
    this._nextAt = 0;      // 다음 음성 토막을 틀 시각(소리 장치 시계)
    this._retry = 0;
    this._lastAudioAt = 0;
    this.onHint = null;    // ('loop') 같은 말이 되풀이돼 끊었다
    this.loops = 0;        // 되풀이를 끊은 횟수
    this.ended = 0;        // 끝까지 튼 음성 길이(초)
    this.stalls = 0;       // 틀려는데 소리 장치가 멈춰 있던 횟수
    this.koChars = 0;      // 받은 한국어 통역 글자 수
    this.behind = 0;       // 밀림(초)
    this.skipSec = 0;      // 따라잡느라 건너뛴 쉼(초)
    this.flushes = 0;      // 너무 밀려 옛말을 버린 횟수
    this._gateUntil = 0;   // 이때까지 마이크를 막는다
    this._nodes = new Set();
    this._q = [];          // 받아 놓고 아직 소리 장치에 걸지 않은 통역 음성 토막
    this._qSecs = 0;       // 그 길이(초)
    this._phrase = 0;      // 구절 번호(긴 쉼마다 하나씩)
    this._inQuiet = 0;     // 받는 쪽에서 이어진 쉼(초)
    this._runQuiet = 0;    // 트는 쪽에서 이어진 쉼(초)
    this.dropSec = 0;      // 너무 밀려 버린 지난 구절(초)
    this._playingPhrase = -1;
    this._seg = 0;         // 마디 번호(낱말 사이 쉼마다 하나씩)
    this._playingSeg = -1;
    this._dropped = [];    // 버린 토막의 구절 번호(시험·점검용)
    this._played = [];     // 건 토막의 구절 번호(시험·점검용)
    this._stream = '';     // 최근 한국어 통역 글(되풀이를 알아채는 데 쓴다)
  }

  url() {
    const base = localStorage.getItem('tvdub.liveapi') || WS_URL;
    return `${base}?key=${encodeURIComponent(this.key)}`;
  }

  start() {
    this.running = true;
    const ctx = this.mic.ctx;
    this.gain = ctx.createGain();
    this.gain.gain.value = 1;
    // 통역 소리는 '영상 칸'으로 내보낸다(아주 작은 그림과 함께). 휴대폰은 영상을 재생하는 동안에는 스스로 잠기지 않고,
    // 마이크 + 재생 칸은 통화로 여기는 꼴이다. 이 길이 안 되는 기기에서는 소리 장치로 바로 내보낸다.
    this.route = 'direct';
    try {
      const dest = ctx.createMediaStreamDestination();
      this.awake = keepAwake(ctx, dest.stream, this.mount);
      const el = this.awake.el;
      this.gain.connect(dest);
      this.el = el; this.route = 'element';
      const direct = () => { // 재생 칸이 거절되면 바로 내보내는 길로 바꾼다
        if (this.route !== 'element') return;
        this.route = 'direct';
        try { this.gain.disconnect(); } catch { /* 이미 끊김 */ }
        this.gain.connect(ctx.destination);
      };
      const p = el.play();
      if (p && p.catch) p.catch(direct);
      el.addEventListener('error', direct);
    } catch {
      this.gain.connect(ctx.destination);
    }
    // 뒤로 갔다 올 때 소리 장치가 멈춰 있으면 다시 깨운다
    this._onCtx = () => { if (this.running && ctx.state !== 'running') ctx.resume().catch(() => {}); };
    ctx.addEventListener('statechange', this._onCtx);
    this.mic.onChunk = (pcm) => this._send(pcm);
    this._connect();
    this._watch = setInterval(() => {
      if (!this.running) return;
      if (this._q.length) this._pump(); // 줄에 남은 음성이 있으면 건다(소리 끝남 알림이 늦을 때를 대비)
      const speaking = performance.now() - this._lastAudioAt < 900;
      this._state(!this.ready ? (this.reconnects || this._retry ? 'reconnecting' : 'connecting') : speaking ? 'speaking' : 'listening');
    }, 200);
  }

  stop() {
    this.running = false;
    clearInterval(this._watch);
    this._q = []; this._qSecs = 0;
    this.mic.onChunk = null;
    const ws = this.ws;
    this.ws = null; this.ready = false;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch { /* 이미 닫힘 */ }
      try { ws.close(1000, 'Done'); } catch { /* 이미 닫힘 */ }
    }
    try { this.gain && this.gain.disconnect(); } catch { /* 이미 끊김 */ }
    try { this.mic.ctx.removeEventListener('statechange', this._onCtx); } catch { /* 이미 닫힘 */ }
    if (this.awake) { this.awake.stop(); this.awake = null; }
    this.el = null;
  }

  _state(s) { if (s !== this.state) { this.state = s; this.onState && this.onState(s); } }

  _connect() {
    if (!this.running) return;
    let ws;
    try { ws = new WebSocket(this.url()); }
    catch (e) { this._fail('통역 서버에 연결하지 못했습니다: ' + e.message); return; }
    ws.onopen = () => {
      const guide = this.title ? `${GUIDE} 지금 보는 작품은 「${this.title}」입니다. 이 작품의 인물 이름과 용어는 한국에서 통용되는 표기에 맞추세요.` : GUIDE;
      ws.send(JSON.stringify({
        setup: {
          model: `models/${LIVE_MODEL}`,
          systemInstruction: { parts: [{ text: guide }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          generationConfig: {
            responseModalities: ['AUDIO'],
            ...(this.voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice } } } } : {}),
            translationConfig: { targetLanguageCode: 'ko', echoTargetLanguage: false },
          },
        },
      }));
    };
    ws.onmessage = async (event) => {
      let msg;
      try { msg = JSON.parse(typeof event.data === 'string' ? event.data : await event.data.text()); }
      catch { return; }
      if (msg.setupComplete) {
        const old = this.ws;
        this.ws = ws; this.ready = true; this._retry = 0;
        if (old && old !== ws && old.readyState === WebSocket.OPEN) { try { old.close(1000, 'Replaced'); } catch { /* 이미 닫힘 */ } }
        return;
      }
      if (msg.goAway) { // 곧 끊긴다는 예고(60분 한도 등) — 새 연결을 먼저 열어 두고 갈아탄다
        this.reconnects++;
        this._connect();
        return;
      }
      const c = msg.serverContent;
      if (!c) return;
      if (c.inputTranscription && c.inputTranscription.text) this._text('src', c.inputTranscription.text);
      // 모델이 알아챈 말의 언어(어떤 언어든 스스로 알아채 한국어로 옮긴다)
      const code = c.inputTranscription && c.inputTranscription.languageCode;
      if (code && code !== this.lang) { this.lang = code; this.onLang && this.onLang(code); }
      if (c.outputTranscription && c.outputTranscription.text) this._text('ko', c.outputTranscription.text);
      for (const part of (c.modelTurn && c.modelTurn.parts) || []) {
        if (part.inlineData && part.inlineData.data) this._play(fromBase64(part.inlineData.data));
      }
      if (c.turnComplete || c.generationComplete) { this._turnEnd = true; this._phrase++; this._seg++; } // 한 차례 말이 끝나면 새 구절로
    };
    ws.onerror = () => { /* onclose 에서 처리 */ };
    ws.onclose = (event) => {
      if (ws !== this.ws && this.ws) return; // 갈아타고 닫은 옛 연결
      if (!this.running) return;
      this.ready = false; this.ws = null;
      const reason = String(event.reason || '');
      // 정해 둔 목소리를 서버가 받아 주지 않으면, 목소리 지정 없이 다시 잇는다
      if (this.voice && !this.got && /voice|invalid.argument|speech.?config/i.test(reason) && !/api key/i.test(reason)) {
        this.voice = ''; this.voiceRefused = true;
        setTimeout(() => this._connect(), 300);
        return;
      }
      const hit = WHY.find(([re]) => re.test(reason));
      if (hit) { this._fail(hit[1], hit[2]); return; }
      if (this._retry >= 5) { this._fail(`통역 서버와 연결이 자꾸 끊깁니다(${event.code}${reason ? ' ' + reason : ''}). 잠시 뒤 다시 해 주세요.`); return; }
      // 그 밖의 끊김(잠깐의 인터넷 문제, 서버 쪽 정리)은 조금 쉬었다 다시 잇는다
      this._retry++; this.reconnects++;
      setTimeout(() => this._connect(), Math.min(4000, 400 * this._retry));
    };
  }

  _fail(text, kind) {
    this.running = false;
    clearInterval(this._watch);
    this.mic.onChunk = null;
    this.onError && this.onError(text, kind || '');
  }

  // 같은 말이 되풀이되면(통역 소리가 마이크로 되돌아와 다시 통역되는 고리) 잠깐 마이크를 막고 틀던 소리를 끊는다
  _breakLoop() {
    this.loops++;
    this._gateUntil = performance.now() + 3000;
    for (const n of this._nodes) { try { n.stop(); } catch { /* 이미 끝남 */ } }
    this._nodes.clear();
    this._q = []; this._qSecs = 0;
    this._nextAt = 0;
    this._stream = '';
    this.ko = ''; this.src = '';
    this.onHint && this.onHint('loop');
  }

  // 마이크가 준 0.04초 토막(16 kHz 16비트)을 보낸다
  _send(pcm) {
    const ws = this.ws;
    if (!this.ready || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (performance.now() < this._gateUntil) pcm = new Int16Array(pcm.length); // 고리를 끊는 동안은 무음을 보낸다(연결은 살려 둔다)
    ws.send(JSON.stringify({
      realtimeInput: { audio: { data: toBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)), mimeType: 'audio/pcm;rate=16000' } },
    }));
    this.sent++;
  }

  // 돌아온 한국어 음성 토막을 끊김 없이 이어서 튼다
  // 받은 통역 음성 토막을 줄에 세운다. 실제로 틀 때는 _pump 가 조금씩 앞당겨 건다.
  // (판 28 의 '밀리면 조용한 토막 건너뛰기'는 낱말 속 자음·끝소리까지 잘라 — 실제 한국어 음성의 약 11% —
  //  말이 빨라지고 발음이 뭉개졌다. 이제 낱말 안은 절대 건드리지 않는다.)
  _play(bytes) {
    const ctx = this.mic.ctx;
    const n = bytes.length >> 1;
    if (!n) return;
    if (performance.now() < this._gateUntil) return; // 고리를 끊는 동안 온 음성은 틀지 않는다
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const buf = ctx.createBuffer(1, n, OUT_RATE);
    const ch = buf.getChannelData(0);
    let sq = 0;
    for (let i = 0; i < n; i++) { const v = dv.getInt16(i * 2, true) / 32768; ch[i] = v; sq += v * v; }
    if (n <= 2 && sq === 0) return; // 말이 시작되기 전에 오는 아주 작은 빈 토막(공식 문서 권고대로 버린다)
    const secs = buf.duration;
    this.got++; this.played += secs;
    if (ctx.state !== 'running') { this.stalls++; ctx.resume().catch(() => {}); } // 소리 장치가 멈춰 있으면 깨운다
    const quiet = Math.sqrt(sq / n) < 0.006;
    // 구절 나누기: 0.25초 넘게 쉬었다가 다시 말이 시작되면 새 구절, 0.12초 넘게 쉬었으면 새 마디(낱말 사이)로 본다
    if (quiet) this._inQuiet += secs;
    else {
      if (this._inQuiet >= 0.25) this._phrase++;
      if (this._inQuiet >= 0.12) this._seg++;
      this._inQuiet = 0;
    }
    this._q.push({ buf, secs, quiet, phrase: this._phrase, seg: this._seg });
    this._qSecs += secs;
    this._pump();
  }

  // 지금 틀어야 할 만큼만(0.6초 앞까지) 소리 장치에 건다. 밀렸을 때는 낱말 사이가 아니라
  // ① 0.3초 넘게 이어지는 긴 쉼만 줄이고 ② 그래도 10초 넘게 밀리면 아직 시작 안 한 '지난 구절'을 통째로 버린다.
  _pump() {
    const ctx = this.mic.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    if (this._nextAt < now + 0.03) this._nextAt = now + 0.06; // 줄이 비었으면 지금부터
    this.behind = Math.max(0, this._nextAt - now) + this._qSecs;
    // 10초 넘게 밀리면 아직 시작 안 한 '지난 구절'을 통째로 버린다. 지금 나오고 있는 구절은 끝까지 들려준다(말 중간에 끊지 않는다).
    // 쉼 없이 빠르게 이어지는 대화라 버릴 구절이 없는데 15초 넘게 밀렸으면, 구절 대신 '마디'(낱말 사이 쉼) 단위로 버린다.
    const dropOlder = (key, playing) => {
      if (!this._q.length) return;
      const newest = this._q[this._q.length - 1][key];
      const keep = [];
      for (const it of this._q) { if (it[key] < newest && it[key] !== playing) { this._qSecs -= it.secs; this.dropSec += it.secs; this._dropped.push(it); } else keep.push(it); }
      if (keep.length < this._q.length) { this._q = keep; this.flushes++; }
    };
    // (판 31: 대표님이 '몇 초 늦더라도 맥락 통역'보다 '영상 속도를 따라가기'를 고름 — 일찍 버린다. 말 빠르기는 그대로 둔다.)
    if (this.behind > 3) dropOlder('phrase', this._playingPhrase);
    if (Math.max(0, this._nextAt - now) + this._qSecs > 5) dropOlder('seg', this._playingSeg);
    // 1.5초 앞까지 걸어 둔다 — 화면이 잠깐 멈추거나 타이머가 늦어져도 말이 끊기지 않게
    while (this._q.length && this._nextAt - now < 1.5) {
      const it = this._q.shift();
      this._qSecs -= it.secs;
      if (it.quiet) {
        this._runQuiet += it.secs;
        if (this.behind > 0.6 && this._runQuiet > 0.15) { this.skipSec += it.secs; continue; } // 밀리기 시작하면 쉼을 0.15초로 줄인다(낱말 속은 안 건드림)
      } else this._runQuiet = 0;
      const node = ctx.createBufferSource();
      node.buffer = it.buf;
      node.connect(this.gain);
      this._nodes.add(node);
      node.onended = () => { this._nodes.delete(node); this.ended += it.secs; this._pump(); }; // 타이머가 늦어져도 소리가 끝날 때마다 다음을 건다
      node._at = this._nextAt;
      node.start(this._nextAt);
      this._nextAt += it.secs;
      this._playingPhrase = it.phrase; this._playingSeg = it.seg;
      this._played.push(it); if (this._played.length > 4000) this._played.splice(0, 2000); // (시험·점검용)
    }
    this._lastAudioAt = performance.now() + Math.max(0, (this._nextAt - now + this._qSecs) * 1000 - 200);
  }

  // 글자(원어·한국어)는 조금씩 온다 — 한 차례 말이 끝나면 새로 쓰고, 너무 길어지면 앞을 덜어 낸다
  _text(which, piece) {
    if (performance.now() < this._gateUntil) return;
    if (this._turnEnd && which === 'ko') { this.ko = ''; this.src = ''; this._turnEnd = false; }
    this[which] = (this[which] + piece).replace(/\s+/g, ' ');
    // 화면에는 마지막 두 문장만 보여 준다
    const parts = this[which].split(/(?<=[.?!。？！…])\s+/).filter(Boolean);
    if (which === 'ko') {
      this.koChars += piece.split(' ').join('').length;
      // 최근에 끝난 문장 여섯 개 가운데 같은 문장이 세 번 나오면 되풀이(고리)로 본다
      this._stream = (this._stream + piece).replace(/\s+/g, ' ').slice(-700);
      const done = this._stream.split(/(?<=[.?!。？！…])\s+/).slice(0, -1).slice(-6).map((s) => s.replace(/[^\p{L}\p{N}]+/gu, ''));
      const count = {};
      for (const s of done) if (s.length >= 6) count[s] = (count[s] || 0) + 1;
      if (Object.values(count).some((n) => n >= 3)) { this._breakLoop(); return; }
    }
    if (parts.length > 2) this[which] = parts.slice(-2).join(' ') + (/\s$/.test(this[which]) ? ' ' : ''); // 끝의 빈칸을 지키지 않으면 다음 문장이 붙어 버린다
    if (this.awake) this.awake.draw(this.ko.trim()); // 작은 창에도 같은 자막을 보여 준다
    this.onText && this.onText({ ko: this.ko.trim(), src: this.src.trim() });
  }
}
