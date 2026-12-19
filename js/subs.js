// 영화·시리즈 자막을 알아서 받아 온다.
//  1) 작품의 IMDb 번호 — 사진·이름을 본 Gemini 가 알려 주고(prep.js), 못 믿겠으면 위키데이터로 다시 찾는다
//  2) 자막 찾기·받기 — Wyzie Subs(무료 키: 하루 1,000번, Gmail 로 받음). 키는 이 기기에만 저장된다.
import { parseSubtitle } from './cues.js';

const WYZIE = 'https://sub.wyzie.io';
const WIKI = 'https://www.wikidata.org/w/api.php';

export const getSubKey = () => localStorage.getItem('tvdub.subkey') || '';
export const setSubKey = (k) => localStorage.setItem('tvdub.subkey', String(k || '').replace(/[\s\u200B-\u200D\uFEFF"'`]/g, ''));

/** 자막 키가 맞는지 본다(한도를 쓰지 않는 주소로). 반환 {ok} · {ok:false, bad:true} · {ok:null}(확인 못 함) */
export async function checkSubKey() {
  try {
    const r = await fetch(`${wyzie()}/sources?${new URLSearchParams({ key: getSubKey() })}`);
    if (r.ok) return { ok: true };
    if (r.status === 401 || r.status === 403) return { ok: false, bad: true };
    return { ok: null };
  } catch { return { ok: null }; }
}
const wyzie = () => localStorage.getItem('tvdub.subapi') || WYZIE;
const wiki = () => localStorage.getItem('tvdub.wikiapi') || WIKI;

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

/** "FROM 시즌 1: 1화", "The Office S02E03", "Dark 1x05" 같은 글에서 제목·시즌·화를 가른다. */
export function splitEpisode(text) {
  const s = String(text || '').trim();
  const pats = [
    /^(.*?)[\s:·-]*시즌\s*(\d+)\D{0,6}?(\d+)\s*(?:화|회|편)/,
    /^(.*?)[\s:·-]*s(?:eason)?\s*(\d+)\s*[\s:·,-]*e(?:p(?:isode)?)?\s*(\d+)/i,
    /^(.*?)[\s:·-]+(\d+)x(\d+)\b/i,
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m && m[1].trim()) return { title: m[1].trim(), season: +m[2], episode: +m[3] };
  }
  const one = s.match(/^(.*?)[\s:·-]+(\d+)\s*(?:화|회)$/); // 시즌 표시 없이 "○○ 3화"
  if (one && one[1].trim()) return { title: one[1].trim(), season: 1, episode: +one[2] };
  return { title: s, season: null, episode: null };
}

// 위키데이터에서 '무엇의 한 종류인가' — 시리즈류 / 영화류
const SERIES = 'P31=Q5398426'; // 텔레비전 시리즈
const FILMS = 'P31=Q11424';     // 영화

/**
 * 제목으로 IMDb 번호를 찾는다(위키데이터 — IMDb 번호가 달린 시리즈/영화만 골라 찾는다).
 * series = 시리즈인가, year = 나온 해(모르면 null). 반환 {imdb, label, description} 또는 null
 */
export async function findImdb(title, { series = false, year = null } = {}) {
  const get = async (params) => {
    const url = `${wiki()}?${new URLSearchParams({ format: 'json', origin: '*', ...params })}`;
    for (let k = 0; ; k++) {
      const r = await fetch(url);
      if (r.ok) return r.json();
      if (r.status === 429 && k < 2) { await new Promise((ok) => setTimeout(ok, 1500 * (k + 1))); continue; }
      throw new Error(`작품 찾기 서버가 답하지 않습니다(${r.status}).`);
    }
  };
  const found = await get({ action: 'query', list: 'search', srlimit: '15', srsearch: `${title} haswbstatement:P345 haswbstatement:${series ? SERIES : FILMS}` });
  const ids = ((found.query && found.query.search) || []).map((x) => x.title).filter((t) => /^Qd+$/.test(t));
  if (!ids.length) return null;
  const ent = await get({ action: 'wbgetentities', ids: ids.join('|'), props: 'claims|labels|descriptions|aliases', languages: 'en|ko' });
  const want = norm(title);
  let best = null;
  ids.forEach((id, order) => {
    const e = ent.entities && ent.entities[id];
    if (!e || !e.claims) return;
    const val = (p) => (e.claims[p] || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value).filter((v) => v != null);
    const imdb = val('P345').find((v) => /^ttd+$/.test(v));
    if (!imdb) return;
    const names = [];
    for (const l of ['en', 'ko']) {
      if (e.labels && e.labels[l]) names.push(e.labels[l].value);
      for (const al of (e.aliases && e.aliases[l]) || []) names.push(al.value);
    }
    const label = (e.labels && e.labels.en && e.labels.en.value) || names[0] || '';
    const desc = (e.descriptions && e.descriptions.en && e.descriptions.en.value) || '';
    const years = [...val('P580'), ...val('P577')].map((t) => t && t.time && +String(t.time).slice(1, 5)).filter(Boolean);
    const dy = (desc.match(/(19|20)dd/) || [])[0];
    if (dy) years.push(+dy);
    let score = 15 - order; // 검색 순서
    if (names.some((n) => norm(n) === want)) score += 20;
    else if (names.some((n) => norm(n).startsWith(want) || want.startsWith(norm(n)))) score += 4;
    if (year && years.some((y) => Math.abs(y - year) <= 1)) score += 12;
    else if (year && years.length) score -= 6;
    if (!best || score > best.score) best = { imdb, label, description: desc, score };
  });
  return best;
}

/** 받은 자막의 작품 이름(media)이 우리가 찾던 이름과 같은 작품인가 */
export function sameWork(media, ...titles) {
  const m = norm(media);
  if (!m) return true; // 이름이 안 왔으면 가릴 수 없다
  return titles.filter(Boolean).some((t) => { const n = norm(t); return n && (m === n || (n.length >= 4 && (m.includes(n) || n.includes(m)))); });
}

const WHY = { 401: '자막 키가 없습니다. 설정에서 넣어 주세요.', 403: '자막 키가 틀렸거나 잠시 막혔습니다. 설정에서 키를 확인해 주세요.', 429: '오늘 자막 받기 한도를 다 썼습니다. 내일 다시 됩니다.' };

async function search(params) {
  const key = getSubKey();
  if (!key) { const e = new Error(WHY[401]); e.needKey = true; throw e; }
  let r;
  try { r = await fetch(`${wyzie()}/search?${new URLSearchParams({ ...params, key })}`); }
  catch (e) { throw new Error('자막 서버에 닿지 못했습니다: ' + e.message); }
  if (r.status === 404) return [];
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    const e = new Error(WHY[r.status] || `자막 서버가 거절했습니다(${r.status}): ${(j && j.message) || ''}`);
    e.needKey = r.status === 401 || (r.status === 403 && /invalid/i.test((j && j.message) || ''));
    throw e;
  }
  return Array.isArray(j) ? j : [];
}

// 좋은 순서: 기계 번역 아님 → 글자 자막(srt·vtt) → (원어는 소리 설명 없는 것) → 많이 받은 것
function rank(list, { avoidHi }) {
  const ok = list.filter((x) => x && x.url && !x.ai && !x.machine && /^(srt|vtt|webvtt)$/i.test(x.format || 'srt'));
  const pool = ok.length ? ok : list.filter((x) => x && x.url);
  return pool.sort((a, b) =>
    (avoidHi ? (a.isHearingImpaired ? 1 : 0) - (b.isHearingImpaired ? 1 : 0) : 0) || (b.downloadCount || 0) - (a.downloadCount || 0));
}

async function download(item) {
  const r = await fetch(item.url);
  if (!r.ok) throw new Error(`자막 파일을 받지 못했습니다(${r.status}).`);
  const buf = await r.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { /* UTF-8 이 아니다 */ }
  for (const enc of ['euc-kr', 'windows-1252']) {
    try { return new TextDecoder(enc).decode(buf); } catch { /* 이 브라우저가 모르는 글자 묶음 */ }
  }
  return new TextDecoder().decode(buf);
}

/**
 * 원어 자막과 한국어 자막을 받는다.
 * 반환 {orig: [{start,end,text}], ko: [{start,end,text}] | null, media, release}
 */
export async function fetchSubtitles({ imdb, season, episode, lang = 'en', onStep }) {
  const base = { id: imdb };
  if (season != null && episode != null) { base.season = String(season); base.episode = String(episode); }
  onStep && onStep('원어 자막 찾는 중');
  const origList = rank(await search({ ...base, language: lang || 'en' }), { avoidHi: true });
  if (!origList.length) throw new Error('이 작품의 원어 자막을 찾지 못했습니다. 「자막 파일」로 직접 넣을 수 있습니다.');
  let orig = null, picked = null;
  for (const it of origList.slice(0, 3)) { // 깨진 파일이면 다음 것으로
    try {
      const set = parseSubtitle(await download(it), it.fileName || 'a.srt').find((s) => !s.korean);
      if (set && set.cues.length >= 5) { orig = set.cues; picked = it; break; }
    } catch { /* 다음 후보 */ }
  }
  if (!orig) throw new Error('받은 원어 자막을 읽지 못했습니다.');

  onStep && onStep('한국어 자막 찾는 중');
  const koCands = [];
  try {
    for (const it of rank(await search({ ...base, language: 'ko' }), { avoidHi: false }).slice(0, 3)) {
      try {
        const set = parseSubtitle(await download(it), it.fileName || 'a.srt').find((s) => s.korean);
        if (set && set.cues.length >= 5) koCands.push(set.cues);
      } catch { /* 다음 후보 */ }
      if (koCands.length >= 2) break;
    }
  } catch (e) { if (e.needKey) throw e; /* 한국어 자막은 없어도 된다(번역으로 대신) */ }
  return { orig, koCands, media: picked.media || '', release: picked.release || picked.fileName || '' };
}
