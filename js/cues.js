// 자막 파일 읽기(SRT · VTT · SMI)와 작품 꾸러미 저장. 순수 모듈(저장만 localStorage).
//
// 꾸러미(pack) = {
//   id, title, lang,            lang = 원어 코드(en, ja …) — 음성 인식에 넘긴다
//   sync:  [{start, end, text}] 원어 대사 — 재생 위치를 찾는 데 쓴다
//   speak: [{start, end, ko}]   한국어 대사 — 이 시각에 말한다
// }

const HANGUL = /[가-힯]/g;

function parseClock(s) {
  const m = String(s).trim().replace(',', '.').match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  if (!m) return NaN;
  return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
}

const clean = (t) => String(t)
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/<[^>]*>/g, '')
  .replace(/\{\\[^}]*\}/g, '')
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/\s+/g, ' ').trim();

function parseSrtVtt(text) {
  const out = [];
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const start = parseClock(a), end = parseClock(z.trim().split(/\s+/)[0]);
    const t = clean(lines.slice(i + 1).join(' '));
    if (isFinite(start) && isFinite(end) && t) out.push({ start, end, text: t });
  }
  return out;
}

// SMI: <SYNC Start=ms><P Class=KRCC>글 … 다음 SYNC 가 끝 시각. 언어(Class)별로 나눠 돌려준다.
function parseSmi(text) {
  const by = {};
  const re = /<SYNC\s+Start\s*=\s*["']?(\d+)["']?[^>]*>/gi;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ at: +m[1] / 1000, from: re.lastIndex, idx: m.index });
  marks.forEach((k, i) => {
    const body = text.slice(k.from, i + 1 < marks.length ? marks[i + 1].idx : text.length);
    const cls = (body.match(/<P[^>]*Class\s*=\s*["']?(\w+)/i) || [, 'X'])[1].toUpperCase();
    const t = clean(body);
    const list = (by[cls] ||= []);
    const prev = list[list.length - 1];
    if (prev && prev.end == null) prev.end = k.at;
    if (t) list.push({ start: k.at, end: null, text: t });
  });
  for (const list of Object.values(by)) for (const c of list) if (c.end == null) c.end = c.start + 3;
  return by;
}

export const isKorean = (cues) => {
  const s = cues.slice(0, 200).map((c) => c.text).join('');
  const k = (s.match(HANGUL) || []).length;
  return s.length > 0 && k / s.length > 0.3;
};

/** 자막 파일 글 → [{name, cues, korean}] (SMI 는 언어별로 여러 벌이 나올 수 있다) */
export function parseSubtitle(text, filename = '') {
  let sets;
  if (/<SAMI|<SYNC/i.test(text)) {
    sets = Object.entries(parseSmi(text)).map(([cls, cues]) => ({ name: cls, cues }));
  } else if (text.trim().startsWith('{')) {
    const j = JSON.parse(text);
    sets = [{ name: 'json', cues: (j.cues || j).map((c) => ({ start: +c.start, end: +c.end, text: clean(c.text) })) }];
  } else {
    sets = [{ name: filename, cues: parseSrtVtt(text) }];
  }
  return sets
    .map((s) => ({ ...s, cues: s.cues.filter((c) => c.text).sort((a, b) => a.start - b.start) }))
    .filter((s) => s.cues.length)
    .map((s) => ({ ...s, korean: isKorean(s.cues) }));
}

/** 한국어 한 줄을 말하는 데 걸릴 시간(초) 어림 — 보통 빠르기에서 1초에 6음절쯤, 쉼표·마침표는 잠깐 쉼 */
export function sayTime(ko) {
  const syl = (String(ko).match(/[가-힯]/g) || []).length + (String(ko).match(/[a-z0-9]+/gi) || []).length * 2;
  const stops = (String(ko).match(/[,.?!…]/g) || []).length;
  return syl / 6 + stops * 0.15 + 0.1;
}

// ---- 저장 ----
const KEY = 'tvdub.pack.';
export function savePack(pack) {
  localStorage.setItem(KEY + pack.id, JSON.stringify({ ...pack, saved: Date.now() }));
}
export function loadPack(id) {
  const s = localStorage.getItem(KEY + id);
  return s ? JSON.parse(s) : null;
}
export function removePack(id) { localStorage.removeItem(KEY + id); }
export function listPacks() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k.startsWith(KEY)) continue;
    try {
      const p = JSON.parse(localStorage.getItem(k));
      out.push({ id: p.id, title: p.title, lines: p.speak.length, saved: p.saved, length: p.speak.length ? p.speak[p.speak.length - 1].end : 0 });
    } catch { /* 깨진 항목은 건너뜀 */ }
  }
  return out.sort((a, b) => b.saved - a.saved);
}
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
