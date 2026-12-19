// 사전작업: 사진으로 작품 알아보기 · 유튜브 영상에서 대사 받기 · 한국어 더빙 대사로 옮기기.
// 구글 Gemini API(무료 등급) 를 브라우저에서 바로 부른다. 키는 이 기기에만 저장된다.
// 요청 형식은 2026-12-19 공식 문서(aistudio.google.com/docs/interactions)대로다.

const DEFAULT_API = 'https://generativelanguage.googleapis.com/v1beta/interactions';
// 무료 등급에서 쓸 수 있는 모델(2026-12-19 공식 가격표). 앞의 것이 붐비거나 없으면 다음 것으로 넘어간다.
export const MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
export const MODEL = MODELS[0];
let prefer = 0; // 마지막으로 답을 준 모델부터 묻는다
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
// 지금 무엇을 하고 있는지 화면에 알릴 곳(없어도 된다)
let notice = null;
export const onNotice = (fn) => { notice = fn; };
const tell = (t) => { try { notice && notice(t); } catch { /* 화면 쪽 오류는 무시 */ } };
// 한 번 물을 때 기다리는 한도(밀리초). 시험할 때만 tvdub.timeout 으로 줄인다.
const limit = (ms) => +(localStorage.getItem('tvdub.timeout') || 0) || ms;
let plain = false; // 생각 깊이 지정을 구글이 안 받아 주면 빼고 묻는다

export const getKey = () => localStorage.getItem('tvdub.key') || '';
// 붙여 넣을 때 딸려 온 빈칸·줄바꿈·안 보이는 글자를 뺀다
export const cleanKey = (k) => String(k || '').replace(/[\s\u200B-\u200D\uFEFF"'`]/g, '');
export const setKey = (k) => localStorage.setItem('tvdub.key', cleanKey(k));
const apiUrl = () => localStorage.getItem('tvdub.api') || DEFAULT_API;

const WHY = {
  authentication: '구글 키가 틀렸거나 만료됐습니다. 설정에서 키를 다시 넣어 주세요.',
  quota_exceeded: '오늘 무료 한도를 다 썼습니다. 내일(태평양 시각 자정 뒤) 다시 됩니다.',
  rate_limit_exceeded: '잠깐 요청이 몰렸습니다. 1분 뒤 다시 해 주세요.',
  too_many_requests: '잠깐 요청이 몰렸습니다. 1분 뒤 다시 해 주세요.',
  permission_denied: '이 키로는 쓸 수 없는 기능입니다.',
  model_not_found: '모델 이름이 바뀐 것 같습니다. 앱을 새로 고쳐야 합니다.',
  service_unavailable: '구글 서버가 지금 붐빕니다. 1~2분 뒤 다시 해 주세요.',
  deadline_exceeded: '구글 서버가 지금 붐빕니다. 1~2분 뒤 다시 해 주세요.',
  api_error: '구글 서버에 잠시 문제가 있습니다. 1~2분 뒤 다시 해 주세요.',
};

async function askOnce(body, model, ms) {
  const key = getKey();
  if (!key) throw new Error('구글 키가 없습니다. 설정에서 넣어 주세요.');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let r, raw = '';
  try {
    r = await fetch(apiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ model, store: false, ...body }),
      signal: ctl.signal,
    });
    raw = await r.text();
  } catch (e) {
    if (ctl.signal.aborted) { const err = new Error(WHY.deadline_exceeded); err.status = 504; err.late = true; throw err; }
    // 연결이 끊김 — 구글이 붐빌 때도 이렇게 끊긴다. 다시 물어 볼 만한 오류로 표시한다.
    const err = new Error('구글과 연결이 끊겼습니다. 인터넷을 확인하거나 1~2분 뒤 다시 해 주세요.');
    err.net = true; err.detail = e.message;
    throw err;
  } finally { clearTimeout(timer); }
  let j = null;
  try { j = JSON.parse(raw); } catch { /* JSON 이 아닌 답 */ }
  if (!r.ok) {
    const e0 = Array.isArray(j) ? j[0] : j;
    const eo = (e0 && e0.error) || e0 || {};
    const code = typeof eo.code === 'string' ? eo.code : (eo.status || '');
    const why = eo.message || raw.slice(0, 300) || '이유를 알려 주지 않았습니다';
    const badKey = r.status === 401 || /api key not valid|api_key_invalid|invalid api key|api key expired/i.test(why + ' ' + raw);
    const err = new Error(badKey ? '구글 키가 맞지 않습니다. 설정에서 구글 키를 다시 붙여 넣어 주세요.' : WHY[code] || `구글이 거절했습니다(${r.status}${code ? ' ' + code : ''}): ${why}`);
    err.status = r.status; err.code = code; err.badKey = badKey;
    throw err;
  }
  if (!j) throw new Error('구글 답을 읽지 못했습니다.');
  const text = (j.steps || [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content || [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text).join('');
  return text;
}

// 글 속에서 JSON 만 골라 읽는다(앞뒤 설명·코드 울타리가 붙어 와도)
function parseLoose(text) {
  const t = String(text).replace(/```(?:json)?/gi, '').trim();
  try { return JSON.parse(t); } catch { /* 아래에서 다시 */ }
  const a = t.search(/[[{]/);
  const b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('JSON 없음');
}

// 붐비면(503 등) 잠깐 쉬었다 한 번 더 묻고, 그래도 안 되거나 답이 늦으면 다음 모델로. 모델이 없다고 하면(404) 바로 다음 모델로.
async function ask(body, { ms = 60000 } = {}) {
  let last = null;
  const wait = limit(ms);
  for (let k = 0; k < MODELS.length; k++) {
    const model = MODELS[(prefer + k) % MODELS.length];
    if (k > 0) tell('다른 모델로 다시 묻고 있습니다');
    for (let attempt = 0; attempt < 2; attempt++) {
      const send = plain && body.generation_config ? (({ generation_config, ...rest }) => rest)(body) : body;
      try {
        const text = await askOnce(send, model, wait);
        prefer = MODELS.indexOf(model);
        return text;
      } catch (e) {
        last = e;
        if (e.status === 400 && !e.badKey && send.generation_config) { plain = true; attempt--; continue; } // 생각 깊이 지정을 빼고 같은 모델에 다시
        const busy = [500, 503].includes(e.status) || e.net; // 붐빔·끊김은 같은 모델에 한 번 더
        if (!busy && !e.late && e.status !== 404) throw e; // 키·한도·요청 잘못은 다시 물어도 같다
        if (!busy) break;                                    // 답이 늦거나 없는 모델 — 다음 모델
        if (attempt === 0) { tell(e.net ? '연결이 끊겨 다시 묻고 있습니다' : '구글이 붐벼 다시 묻고 있습니다'); await pause(1500); }
      }
    }
  }
  throw last;
}

const QUICK = { thinking_level: 'low' }; // 작품 알아보기처럼 간단한 물음은 오래 생각하지 않게

/** 구글 키가 맞는지 아주 짧게 물어 본다. 반환 {ok, why} */
export async function checkKey() {
  try { await ask({ input: 'Reply with the single word: ok', generation_config: QUICK }, { ms: 20000 }); return { ok: true }; }
  catch (e) { return { ok: false, bad: !!e.badKey, why: e.message }; }
}

async function askJson(body, schema, opt) {
  let text;
  try {
    text = await ask({ ...body, response_format: { type: 'text', mime_type: 'application/json', schema } }, opt);
  } catch (e) {
    if (e.status !== 400) throw e;
    // 답 형식 지정을 구글이 받아 주지 않을 때: 형식을 글로 일러 주고 다시 묻는다
    const hint = '\n\nAnswer with ONLY one JSON value, no markdown and no explanation, matching this JSON Schema:\n' + JSON.stringify(schema);
    const input = typeof body.input === 'string' ? body.input + hint : [...body.input, { type: 'text', text: hint }];
    if (e.badKey) throw e; // 키가 틀린 것이면 다시 물어도 같다
    try { text = await ask({ ...body, input }, opt); }
    catch (e2) { if (!e2.badKey) e2.message += ' (형식 지정 없이 다시 물어도 같음 — 처음 거절: ' + e.message + ')'; throw e2; }
  }
  try { return parseLoose(text); }
  catch { throw new Error('구글 답을 읽지 못했습니다(형식 오류): ' + String(text).slice(0, 120)); }
}

const WORK_FIELDS = 'kind: "youtube" if it is a YouTube video, "movie", "series", "broadcast" for live TV/news/sports, else "unknown". title: the title exactly as shown or as you recognise it. original_title: the official original-language title as listed on IMDb (e.g. "From", "Money Heist" -> "La casa de papel"); "" if unsure. english_title: the title IMDb shows in English, in Latin letters (e.g. "3 Body Problem" for 삼체, "Squid Game" for 오징어 게임, "Money Heist"); "" if unsure. year: first release year, -1 if unsure. season and episode: integers for a series episode, -1 if not shown or not a series. episode_label: season/episode as text for display, e.g. "시즌 1: 1화", else "". language: BCP-47 code of the language SPOKEN in the content (e.g. "en", "ja"). imdb_id: the IMDb id of the movie or of the SERIES (not the episode), like "tt0133093" - only if you are certain, otherwise "". channel: uploader/channel/network if known, else "".';
const WORK_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['youtube', 'movie', 'series', 'broadcast', 'unknown'] },
    title: { type: 'string' }, original_title: { type: 'string' }, english_title: { type: 'string' }, year: { type: 'number' },
    season: { type: 'number' }, episode: { type: 'number' }, episode_label: { type: 'string' },
    language: { type: 'string' }, imdb_id: { type: 'string' }, channel: { type: 'string' },
    position_seconds: { type: 'number' },
  },
  required: ['kind', 'title', 'original_title', 'year', 'season', 'episode', 'language', 'imdb_id', 'position_seconds'],
};

const tidyWork = (w) => { for (const k of ['year', 'season', 'episode']) w[k] = Number.isFinite(+w[k]) ? Math.round(+w[k]) : -1; w.position_seconds = Number.isFinite(+w.position_seconds) ? +w.position_seconds : -1; for (const k of ['title', 'original_title', 'english_title', 'language', 'imdb_id', 'kind']) w[k] = String(w[k] ?? ''); return w; };

/** 사진(TV·모니터 화면) → 작품 정보 {kind, title, original_title, year, season, episode, episode_label, language, imdb_id, position_seconds} */
export async function identify(base64, mime) {
  return tidyWork(await askJson({
    generation_config: QUICK,
    input: [
      { type: 'text', text: 'This photo shows a TV or monitor screen playing some video. Identify what is playing. ' + WORK_FIELDS + ' position_seconds: the current playback position in seconds if a progress bar or time code is visible, else -1. Do not guess a title you cannot support from the image; use "" instead.' },
      { type: 'image', data: base64, mime_type: mime },
    ],
  }, WORK_SCHEMA, { ms: 25000 }));
}

/** 적어 준 이름(예: "프롬 시즌 1 1화") → 같은 꼴의 작품 정보 */
export async function lookupWork(text) {
  return tidyWork(await askJson({
    generation_config: QUICK,
    input: 'A person typed this to say which movie or TV episode they are about to watch: "' + String(text).replace(/"/g, "'") + '". Work out which title it is. ' + WORK_FIELDS + ' position_seconds: -1.',
  }, WORK_SCHEMA, { ms: 25000 }));
}

const DUB_RULES = `Write Korean DUBBING lines: natural spoken Korean as a voice actor would say it, not a literal translation.
- Each line must be sayable within the time given (about 6 Korean syllables per second). Shorten freely; keep the meaning.
- Keep the speaker's tone (casual/formal). Use 존댓말 for talks and narration, 반말 between close characters.
- Names: write them in Hangul. Numbers: write as they are spoken in Korean.
- For lines with no speech (laughter, music, sound effects, applause) give "".`;

const LINES_SCHEMA = {
  type: 'array',
  items: { type: 'object', properties: { i: { type: 'number' }, ko: { type: 'string' } }, required: ['i', 'ko'] },
};

/** 원어 자막 → 한국어 더빙 대사. cues = [{start, end, text}], 반환 = 같은 길이의 ko 배열 */
export async function translate(cues, { title = '', onProgress } = {}) {
  const ko = new Array(cues.length).fill('');
  const SIZE = 150;
  for (let a = 0; a < cues.length; a += SIZE) {
    const part = cues.slice(a, a + SIZE).map((c, k) => {
      const i = a + k;
      const next = i + 1 < cues.length ? cues[i + 1].start : c.end;
      return { i, sec: +Math.max(0.6, Math.max(c.end, next) - c.start).toFixed(1), text: c.text };
    });
    const out = await askJson({
      system_instruction: DUB_RULES,
      input: `Title: ${title || '(unknown)'}\nTranslate every item. "sec" is the time available for the line. Return one object per item with the same "i".\n${JSON.stringify(part)}`,
    }, LINES_SCHEMA, { ms: 120000 });
    for (const o of out) { const i = Math.round(+o.i); if (i >= a && i < a + SIZE) ko[i] = String(o.ko || '').trim(); }
    onProgress && onProgress(Math.min(cues.length, a + SIZE), cues.length);
  }
  return ko;
}

const YT_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: { start: { type: 'number' }, end: { type: 'number' }, text: { type: 'string' }, ko: { type: 'string' } },
    required: ['start', 'end', 'text', 'ko'],
  },
};

export function youtubeId(url) {
  const m = String(url).match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
  return m ? m[1] : null;
}

/**
 * 유튜브 영상(공개 영상만)에서 대사와 한국어 더빙 대사를 시각과 함께 받는다. 10분씩 끊어서 묻는다.
 * 반환 {sync, speak}. 시각은 모델이 들은 대로라 자막 파일보다 거칠 수 있다.
 */
export async function youtubeLines(url, { title = '', duration = 0, onProgress, maxMinutes = 180 } = {}) {
  const id = youtubeId(url);
  if (!id) throw new Error('유튜브 주소를 알아보지 못했습니다.');
  const uri = `https://www.youtube.com/watch?v=${id}`;
  const SPAN = 600;
  const whole = duration > 0 && duration <= 900; // 15분 안쪽 영상은 통째로 한 번에 묻는다(가장 단순한 요청)
  const sync = [], speak = [];
  for (let from = 0; from < maxMinutes * 60; from += SPAN) {
    let part;
    const video = whole ? { type: 'video', uri } : { type: 'video', uri, processing: { type: 'static', start_offset: `${from}s`, end_offset: `${from + SPAN}s`, fps: 0.2 } };
    const where = whole ? 'the video' : `this part of the video (this part begins at ${from} s)`;
    try {
      part = await askJson({
        system_instruction: DUB_RULES,
        input: [
          video,
          { type: 'text', text: `Title: ${title || '(unknown)'}\nTranscribe every spoken line in ${where}, in order, in the language spoken (verbatim, one short sentence or clause per item, at most about 12 words). "start" and "end" are seconds from the beginning of the WHOLE video, to one decimal place, marking exactly when the words are spoken. "ko" is the Korean dubbing line for that item. Skip music and sound effects. If nobody speaks, return [].` },
        ],
      }, YT_SCHEMA, { ms: 300000 });
    } catch (e) {
      if (from > 0 && e.status === 400) break; // 영상 끝을 넘어섰다
      throw e;
    }
    const good = part.filter((p) => isFinite(p.start) && isFinite(p.end) && p.text).sort((a, b) => a.start - b.start);
    if (!good.length && from > 0) break;
    for (const p of good) {
      sync.push({ start: p.start, end: Math.max(p.end, p.start + 0.3), text: p.text });
      speak.push({ start: p.start, end: Math.max(p.end, p.start + 0.3), ko: String(p.ko || '').trim() });
    }
    onProgress && onProgress(whole ? duration : from + SPAN);
    if (whole) break;
    if (duration > 0 && from + SPAN >= duration) break; // 영상 끝까지 받았다
    if (!duration && good.length && good[good.length - 1].end < from + SPAN - 120) break; // 길이를 모를 때: 이 토막 끝 2분 넘게 말이 없으면 끝난 것으로
  }
  if (!sync.length) throw new Error('이 영상에서 대사를 받지 못했습니다.');
  return { sync, speak };
}
