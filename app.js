// 화면과 흐름. 부품은 js/ 아래.
import { parseSubtitle, savePack, loadPack, removePack, listPacks, newId, speakable, plainOrig, alignTo, shiftCues } from './js/cues.js';
import { identify, lookupWork, translate, youtubeLines, youtubeId, getKey, setKey, checkKey, onNotice } from './js/prep.js';
import { fetchSubtitles, findImdb, findImdbByTitle, splitEpisode, sameWork, getSubKey, setSubKey, checkSubKey } from './js/subs.js';
import { Asr, MODELS } from './js/asr.js';
import { Mic } from './js/mic.js';
import { Speaker } from './js/speaker.js';
import { Engine } from './js/engine.js';
import { Viz } from './js/viz.js';
import { findYoutube } from './js/yt.js';
import { LiveDub } from './js/live.js';
import { keepAwake } from './js/awake.js';

const $ = (id) => document.getElementById(id);
const fmt = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
const icon = (name) => `<svg class="i"><use href="#i-${name}"/></svg>`;

const state = { photo: null, pack: null, asr: null, mic: null, engine: null, speaker: new Speaker(), wake: null, viz: new Viz($('viz')) };
window.__tvdub = state; // 점검·시험용

// ---------- 새 판 확인 ----------
// 홈 화면에 추가한 앱은 새로 고침 단추가 없다. 켜질 때와 다시 앞으로 나올 때 새 판이 올라왔는지 보고,
// 올라왔으면 파일을 새로 받아 스스로 다시 연다(통역 중에는 건드리지 않는다).
const VERSION = '12.20 · 34';
const FILES = ['./', './index.html', './app.js', './style.css', './manifest.webmanifest', './sw.js',
  ...['asr-worker', 'asr', 'cues', 'engine', 'level', 'match', 'mic', 'prep', 'speaker', 'subs', 'tracker', 'viz', 'yt', 'live', 'awake'].map((n) => `./js/${n}.js`)];
for (const el of document.querySelectorAll('.ver')) el.textContent = '판 ' + VERSION;
// 반환: 'same'(지금이 최신) · 'new'(새 판이 있음) · 'offline'(확인 못 함)
let latest = ''; // 서버에 올라와 있는 판
async function latestVersion() {
  try {
    const { v } = await (await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' })).json();
    latest = v || VERSION;
    return !v || v === VERSION ? 'same' : 'new';
  } catch { return 'offline'; }
}
// 새 판 받기 — 사람이 눌렀을 때만 한다(스스로 다시 열다가 화면이 안 뜨는 일이 없게)
async function takeUpdate() {
  await Promise.all(FILES.map((f) => fetch(f, { cache: 'reload' }).catch(() => {})));
  location.replace(location.pathname + '?v=' + Date.now());
}
// 예전 판이 붙여 둔 일꾼은 떼어 낸다(아이폰에서 화면 열기를 막을 수 있다)
if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
$('updateBtn').onclick = async () => {
  const el = $('updateMsg');
  if (state.engine) { el.textContent = '통역을 멈춘 뒤 눌러 주세요.'; return; }
  el.textContent = '새 판이 있는지 보고 있습니다';
  const r = await latestVersion();
  if (r === 'new') { el.textContent = '새 판을 받아 다시 엽니다.'; await takeUpdate(); }
  else el.textContent = r === 'same' ? '지금이 최신 판입니다.' : '인터넷에 닿지 못해 확인하지 못했습니다.';
};
// 켤 때와 다시 앞으로 나올 때 새 판이 있으면 첫 화면 위에 알림 띠를 보여 준다
async function hintUpdate() {
  if (state.engine || state.live || state.busy) return; // 통역 중이거나 준비 중에는 건드리지 않는다
  const r = await latestVersion();
  if (r !== 'new') { $('newVer').classList.add('hide'); return; }
  // 새 판은 스스로 받는다 — 같은 판을 두 번 받으려 들지는 않는다(받아도 그대로면 되풀이하지 않고 띠만 보여 준다)
  if (localStorage.getItem('tvdub.autoUpdate') !== latest && !state.engine && !state.live && !state.busy) {
    localStorage.setItem('tvdub.autoUpdate', latest);
    takeUpdate();
    return true; // 곧 다시 열린다 — 다른 일을 시작하지 않게 알린다
  }
  $('newVer').classList.remove('hide');
}
$('newVer').onclick = () => { $('newVer').textContent = '새 판을 받는 중입니다'; takeUpdate(); };
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  hintUpdate();
  if ((state.live || state.engine) && navigator.wakeLock) { try { state.wake = await navigator.wakeLock.request('screen'); } catch { /* 화면 켜짐 유지를 못 쓰는 기기 */ } }
  // 휴대폰을 잠그거나 다른 앱으로 가면 아이폰이 마이크를 끊는다 — 돌아오면 누르지 않아도 다시 통역을 시작한다
  if (state.live && state.mic) {
    const track = state.mic.stream && state.mic.stream.getAudioTracks()[0];
    const dead = !track || track.readyState !== 'live' || track.muted || state.mic.ctx.state !== 'running' || !state.live.running;
    if (dead) { stopLive(); openLive(); startLive(true); $('playMsg').textContent = '화면을 잠그거나 다른 앱에 다녀와서 끊겼던 통역을 다시 시작했습니다.'; }
    else armDim();
  }
});

// ---------- 설정 서랍 ----------
const sheet = $('sheet');
$('openSet').onclick = () => openSettings();
$('closeSet').onclick = () => sheet.close();
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); }); // 바깥을 누르면 닫힘
// 키는 적는 대로 저장하고, 잠깐 멈추면 맞는지 바로 확인해 알려 준다
const say = (id, text, cls) => { const el = $(id); el.textContent = text; el.className = 'note' + (cls ? ' ' + cls : ''); };
let keyTimer = 0, subTimer = 0, keySeq = 0, subSeq = 0;
async function verifyKey() {
  const k = getKey(), n = ++keySeq;
  if (!k) return say('keyState', '');
  if (/^wyzie-/i.test(k)) return say('keyState', '이것은 자막 키입니다. 아래 「자막 키」 칸에 넣고, 여기에는 구글 키를 넣어 주세요.', 'bad');
  say('keyState', '구글 키를 확인하고 있습니다');
  const r = await checkKey();
  if (n !== keySeq) return;
  if (r.ok) say('keyState', '구글 키가 맞습니다.', 'good');
  else if (r.bad) say('keyState', '구글 키가 맞지 않습니다. AI Studio 에서 키를 다시 복사해 붙여 넣어 주세요.', 'bad');
  else say('keyState', '확인하지 못했습니다. ' + r.why);
}
async function verifySubKey() {
  const k = getSubKey(), n = ++subSeq;
  if (!k) return say('subKeyState', '');
  if (!/^wyzie-/i.test(k)) return say('subKeyState', '자막 키는 wyzie- 로 시작합니다. 구글 키라면 위 칸에 넣어 주세요.', 'bad');
  say('subKeyState', '자막 키를 확인하고 있습니다');
  const r = await checkSubKey();
  if (n !== subSeq) return;
  if (r.ok) say('subKeyState', '자막 키가 맞습니다.', 'good');
  else if (r.bad) say('subKeyState', '자막 키가 맞지 않습니다. 다시 복사해 붙여 넣어 주세요.', 'bad');
  else say('subKeyState', '');
}
$('key').value = getKey();
$('key').addEventListener('input', () => { setKey($('key').value); clearTimeout(keyTimer); keyTimer = setTimeout(verifyKey, 700); });
$('key').addEventListener('change', () => { $('key').value = getKey(); });
$('subKey').value = getSubKey();
$('subKey').addEventListener('input', () => { setSubKey($('subKey').value); clearTimeout(subTimer); subTimer = setTimeout(verifySubKey, 700); });
$('subKey').addEventListener('change', () => { $('subKey').value = getSubKey(); });
function openSettings(focusId) { sheet.showModal(); $(focusId || 'sheetIn').focus(); verifyKey(); verifySubKey(); }
function setModel(v) {
  $('model').value = v;
  localStorage.setItem('tvdub.model', v);
  for (const b of $('modelSeg').children) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  if (state.asr && state.asr.model !== MODELS[v]) { state.asr.close(); state.asr = null; }
}
setModel(localStorage.getItem('tvdub.model') || 'sturdy');
for (const b of $('modelSeg').children) b.onclick = () => setModel(b.dataset.v);

// ---------- 고르는 칸 ----------
function selectTab(name) {
  for (const o of document.querySelectorAll('.tile')) o.setAttribute('aria-selected', String(o.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('hide', p.dataset.panel !== name);
}
for (const t of document.querySelectorAll('.tile')) t.onclick = () => selectTab(t.dataset.tab);
for (const [id, nameId] of [['subOrig', 'subOrigName'], ['subKo', 'subKoName']]) {
  const input = $(id), label = document.querySelector(`label[for=${id}]`), first = $(nameId).textContent;
  input.addEventListener('change', () => {
    const f = input.files[0];
    $(nameId).textContent = f ? f.name : first;
    label.classList.toggle('has', !!f);
  });
}

// ---------- 내 작품 ----------
// 포스터 빛깔: 극장 느낌이 나는 여덟 가지 가운데 제목에 따라 하나
const POSTERS = [['#e0a15a', '#5a2410'], ['#c2566f', '#3a0f2c'], ['#5c7fd6', '#141a4a'], ['#3fa58f', '#0b2f33'], ['#a86fd1', '#2a1247'], ['#d8744a', '#3d1408'], ['#6f93a8', '#16242e'], ['#c9b06a', '#3b2d0e']];
function posterStyle(title) {
  let h = 7;
  for (const ch of title) h = (h * 31 + ch.codePointAt(0)) % 9973;
  const [a, b] = POSTERS[h % POSTERS.length];
  return `background: linear-gradient(155deg, ${a}, ${b})`;
}
function drawPacks() {
  const list = listPacks();
  const box = $('packs');
  box.innerHTML = '';
  $('packCount').textContent = list.length ? `${list.length}편` : '';
  if (!list.length) {
    box.innerHTML = `<div class="empty">
      <svg viewBox="0 0 120 76" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="22" y="8" width="76" height="48" rx="7"/><path d="M52 23v18l15-9z"/><path d="M48 66h24M60 56v10"/><path d="M10 24q-5 8 0 16M110 24q5 8 0 16" opacity=".6"/></svg>
      준비해 둔 작품이 여기에 모입니다.</div>`;
    return;
  }
  for (const p of list) {
    const title = p.title || '이름 없는 작품';
    const el = document.createElement('div');
    el.className = 'work';
    el.innerHTML = `<div class="poster"></div><div class="meta"><b></b><span></span></div>
      <button class="del" aria-label="지우기">${icon('trash')}</button><span class="go">${icon('play')}</span>`;
    const poster = el.querySelector('.poster');
    poster.style.cssText = posterStyle(title);
    poster.textContent = [...title.replace(/^[^\p{L}\p{N}]+/u, '')][0] || '·';
    el.querySelector('b').textContent = title;
    el.querySelector('.meta span').textContent = `대사 ${p.lines.toLocaleString()}줄 · ${fmt(p.length)}`;
    el.onclick = () => openPack(loadPack(p.id));
    el.querySelector('.del').onclick = (e) => {
      e.stopPropagation();
      if (confirm(`「${title}」을 지울까요?`)) { removePack(p.id); drawPacks(); }
    };
    box.appendChild(el);
  }
}
drawPacks();

// ---------- 사진 ----------
const readB64 = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(file); });
const readText = (file) => file.text();

// 큰 사진은 줄여서 보낸다(긴 변 1600)
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return { data: c.toDataURL('image/jpeg', 0.85).split(',')[1], mime: 'image/jpeg' };
  } catch { return { data: await readB64(file), mime: file.type || 'image/jpeg' }; }
}

const KIND = { youtube: '유튜브 영상', movie: '영화', series: '시리즈', broadcast: '방송', unknown: '알 수 없는 영상' };
$('photo').addEventListener('change', async () => {
  const f = $('photo').files[0];
  const msg = $('photoMsg');
  if (!f) return;
  msg.className = 'note';
  const img = document.createElement('img');
  img.src = URL.createObjectURL(f); img.alt = '';
  $('photoThumb').replaceChildren(img);
  if (!getKey()) { msg.textContent = '사진으로 알아보려면 설정에 구글 키가 있어야 합니다. 없으면 작품 이름을 직접 적어 주세요.'; return; }
  // 몇 초째 무엇을 하고 있는지 보여 준다 — 멈춘 것처럼 보이지 않게
  const t0 = Date.now();
  let auto = false;
  let doing = '사진을 보고 있습니다';
  const show = () => { msg.textContent = `${doing} · ${Math.round((Date.now() - t0) / 1000)}초`; };
  const tick = setInterval(show, 1000);
  onNotice((t) => { doing = t; show(); });
  show();
  try {
    const small = await shrink(f);
    const r = await identify(small.data, small.mime);
    state.photo = r;
    // 바로 통역에도 알려 준다(인물 이름·용어를 맞추는 데 쓴다)
    if (r.title) { $('liveTitle').value = r.english_title || r.original_title || r.title; localStorage.setItem('tvdub.liveTitle', $('liveTitle').value); }
    const ep = r.episode_label || (r.season > 0 && r.episode > 0 ? `시즌 ${r.season} ${r.episode}화` : '');
    if (r.title) $('title').value = r.title + (ep ? ' ' + ep : '');
    if (r.language) { const code = r.language.slice(0, 2).toLowerCase(); if ([...$('lang').options].some((o) => o.value === code)) $('lang').value = code; }
    const pos = r.position_seconds >= 0 ? ` 지금 ${fmt(r.position_seconds)} 근처입니다.` : '';
    if (!r.title) { msg.className = 'note'; msg.textContent = '무슨 작품인지 알아보지 못했습니다. 제목이 보이게 다시 찍거나, 아래에 작품 이름을 적어 주세요.'; return; }
    if (r.kind === 'broadcast') { msg.className = 'note'; msg.textContent = `방송 「${r.title}」로 알아봤습니다. 생방송은 미리 받을 대사가 없어 이 방식으로는 안 됩니다.`; return; }
    msg.className = 'note good';
    msg.textContent = `${KIND[r.kind] || '영상'} 「${r.title}」로 알아봤습니다.${pos} 바로 준비를 시작합니다.`;
    auto = true; // 찍기만 하면 준비 → 통역 시작까지 이어서 한다
  } catch (e) {
    msg.textContent = e.badKey ? '사진을 알아보려면 구글 키가 맞아야 합니다. 설정을 열어 두었으니 키를 다시 붙여 넣어 주세요.' : '사진을 알아보지 못했습니다. ' + e.message;
    if (e.badKey) openSettings('key');
  } finally { clearInterval(tick); onNotice(null); }
  if (auto) prepare(true);
});

// ---------- 사전작업 ----------
function steps(names) {
  const ul = $('steps');
  ul.innerHTML = '';
  const li = names.map((n) => { const el = document.createElement('li'); el.innerHTML = '<span></span><em></em>'; el.firstChild.textContent = n; ul.appendChild(el); return el; });
  const set = (i, cls, extra) => { li[i].className = cls; li[i].lastChild.textContent = extra || ''; };
  return { now: (i, x) => set(i, 'now', x), done: (i, x) => set(i, 'done', x), fail: (i) => set(i, 'fail', '') };
}

async function ensureAsr(onProgress) {
  const model = MODELS[$('model').value] || MODELS.sturdy;
  if (state.asr && state.asr.model === model) return state.asr;
  if (state.asr) state.asr.close();
  const asr = new Asr();
  const seen = new Map();
  asr.onProgress = (p) => {
    seen.set(p.file, [p.loaded, p.total]);
    let a = 0, b = 0;
    for (const [l, t] of seen.values()) { a += l; b += t; }
    onProgress && onProgress(a, b);
  };
  await asr.load(model);
  state.asr = asr;
  return asr;
}
const mb = (a, b) => `${(a / 1048576).toFixed(0)} / ${(b / 1048576).toFixed(0)} MB`;

// 사진·이름으로 작품을 알아내고, 원어 자막과 한국어 자막을 받아 온다
async function autoSubtitles(title, st) {
  // 작품 정보: 사진에서 알아낸 것이 지금 이름과 같은 작품이면 그대로, 아니면 이름으로 다시 알아본다
  let w = state.photo && state.photo.title && title.startsWith(state.photo.title) ? state.photo : null;
  if (!w && getKey()) { st.now(0, '작품 알아보는 중'); try { w = await lookupWork(title); } catch { /* 이름만으로 찾는다 */ } }
  if (w && w.kind === 'youtube') return { youtube: w }; // 유튜브 영상은 부른 쪽에서 영상을 찾아 대사를 받는다
  if (!getSubKey()) {
    const e = new Error('영화·시리즈 자막을 자동으로 받으려면 자막 키가 한 번 필요합니다. 설정을 열어 두었으니, 안내대로 무료 키를 받아 넣고 「준비 시작」을 다시 눌러 주세요.');
    e.openSet = true; throw e;
  }
  if (w && w.kind === 'broadcast') throw new Error('생방송은 미리 받을 대사가 없어 이 방식으로는 안 됩니다.');
  const parts = splitEpisode(title);
  const hasLatin = (t) => /[a-z]/i.test(t || '');
  // 로마자 제목: 구글이 알려 준 영어 제목 → 원제 → 적어 준 이름
  const names = [w && w.english_title, w && w.original_title, w && w.title, parts.title].filter(Boolean);
  const latinName = names.find(hasLatin) || '';
  const season = w && w.season > 0 ? w.season : parts.season;
  const episode = w && w.episode > 0 ? w.episode : parts.episode;
  const series = (w && w.kind === 'series') || season != null;
  if (series && (season == null || episode == null)) throw new Error('시리즈는 몇 시즌 몇 화인지 알아야 합니다. 작품 이름 끝에 적어 주세요 (보기: 시즌 1 3화).');
  const lang = $('lang').value || (w && w.language ? w.language.slice(0, 2) : 'en');
  const year = w && w.year > 0 ? w.year : null;
  const trail = []; // 어디까지 갔는지 — 실패하면 화면에 보여 준다

  // 작품 번호 후보: ① IMDb 제목 찾기 ② 구글이 기억한 번호 ③ 위키데이터
  const cands = [];
  const add = (imdb, from, sure) => { if (imdb && !cands.some((c) => c.imdb === imdb)) cands.push({ imdb, from, sure }); };
  if (latinName) {
    st.now(0, '작품 번호 찾는 중');
    const hit = await findImdbByTitle(latinName, { series, year }).catch(() => null);
    if (hit) add(hit.imdb, 'IMDb', true); else trail.push(`IMDb 에서 「${latinName}」 못 찾음`);
  } else trail.push('영어 제목을 모름');
  if (w && /^tt\d{6,10}$/.test(w.imdb_id || '')) add(w.imdb_id, '구글', false);
  if (!cands.some((c) => c.sure)) {
    const hit = await findImdb(latinName || names[0], { series, year }).catch(() => null);
    if (hit) add(hit.imdb, '위키데이터', true); else trail.push('위키데이터에서 못 찾음');
  }
  if (!cands.length) throw new Error(`작품을 정확히 찾지 못했습니다. 작품 이름을 영어 제목으로 적어 다시 해 주세요 (보기: 3 Body Problem 시즌 1 1화).\n(${trail.join(' → ')})`);

  let lastErr = null;
  for (const c of cands) {
    st.now(0, '자막 찾는 중');
    try {
      const r = await fetchSubtitles({ imdb: c.imdb, season: series ? season : null, episode: series ? episode : null, lang, onStep: (t) => st.now(0, t) });
      if (!c.sure && !sameWork(r.media, ...names)) { trail.push(`${c.imdb}(${c.from}) 은 다른 작품 「${r.media}」`); continue; }
      return r;
    } catch (e) {
      if (e.needKey) throw e;
      lastErr = e;
      trail.push(`${c.imdb}(${c.from}): ${e.message}`);
    }
  }
  throw new Error(`이 작품의 자막을 받지 못했습니다.\n(${trail.join(' → ')})`);
}

// 한국어 자막 후보 가운데 원어 자막 시각에 잘 맞는 것을 골라 그 시각으로 옮긴다. 맞는 것이 없으면 null
function fitKorean(sync, cands) {
  let best = null;
  for (const ko of cands) {
    const a = alignTo(sync, ko);
    if (a.score >= 0.6 && a.score - a.base >= 0.15 && (!best || a.score > best.a.score)) best = { ko, a };
  }
  if (!best) return null;
  return shiftCues(best.ko, best.a).map((c) => ({ start: c.start, end: c.end, ko: speakable(c.text) })).filter((c) => c.ko);
}

// 준비: 대사 받기 → 한국어 대사 → 소리 알아듣기 준비 → 저장 → 재생 화면에서 통역 시작까지 이어서 한다
async function prepare(auto) {
  if (state.busy) return;
  state.busy = true;
  const err = $('prepErr');
  err.textContent = '';
  const st = steps(['대사 받기', '한국어 대사 만들기', '소리 알아듣기 준비', '저장']);
  let at = 0;
  $('go').disabled = true;
  if (auto) $('steps').scrollIntoView({ block: 'center', behavior: 'smooth' });
  onNotice((t) => st.now(at, t));
  try {
    const title = $('title').value.trim();
    const fo = $('subOrig').files[0], fk = $('subKo').files[0];
    const yt = $('yt').value.trim();
    let sync = null, speak = null;

    st.now(0);
    if (fo) {
      const sets = parseSubtitle(await readText(fo), fo.name);
      const orig = sets.find((s) => !s.korean);
      if (!orig) throw new Error('이 파일은 한국어 자막뿐입니다. 위치를 맞추려면 원어(작품에서 말하는 언어) 자막이 필요합니다.');
      sync = orig.cues.map((c) => ({ ...c, text: plainOrig(c.text) })).filter((c) => c.text);
      let koSet = sets.find((s) => s.korean);
      if (fk) koSet = parseSubtitle(await readText(fk), fk.name).find((s) => s.korean) || koSet;
      if (koSet) speak = koSet.cues.map((c) => ({ start: c.start, end: c.end, ko: speakable(c.text) })).filter((c) => c.ko);
      st.done(0, `원어 ${sync.length}줄${koSet ? ' · 한국어 ' + speak.length + '줄' : ''}`);
    } else if (yt) {
      if (!youtubeId(yt)) throw new Error('유튜브 주소를 알아보지 못했습니다.');
      const r = await youtubeLines(yt, { title, onProgress: (sec) => st.now(0, `${fmt(sec)} 까지`) });
      sync = r.sync; speak = r.speak;
      st.done(0, `${sync.length}줄`);
    } else {
      if (!title) throw new Error('먼저 화면을 찍거나 작품 이름을 적어 주세요.');
      const r = await autoSubtitles(title, st);
      if (r.youtube) {
        // 유튜브 영상: 제목으로 영상을 찾고, 구글이 영상을 직접 보고 대사를 받아 적는다
        st.now(0, '유튜브에서 영상 찾는 중');
        const hit = await findYoutube(r.youtube.title || title, { channel: r.youtube.channel || '' });
        if (!hit) { selectTab('yt'); throw new Error('유튜브에서 이 영상을 찾지 못했습니다. 유튜브 앱에서 공유 → 링크 복사한 주소를 위 칸에 붙인 뒤 다시 눌러 주세요.'); }
        $('yt').value = `https://youtu.be/${hit.id}`;
        st.now(0, '영상을 보며 대사 받는 중');
        const y = await youtubeLines($('yt').value, { title: hit.title, duration: hit.sec || 0, onProgress: (sec) => st.now(0, `${fmt(sec)} 까지`) });
        sync = y.sync; speak = y.speak;
        st.done(0, `「${hit.title}」 ${sync.length}줄`);
      } else {
        sync = r.orig.map((c) => ({ ...c, text: plainOrig(c.text) })).filter((c) => c.text);
        speak = fitKorean(sync, r.koCands);
        st.done(0, `대사 ${sync.length}줄${speak ? ' · 한국어 자막 찾음' : ''}`);
      }
    }

    at = 1; st.now(1);
    if (!speak) {
      if (!getKey()) throw new Error('한국어 자막을 찾지 못해 번역이 필요한데, 구글 키가 없습니다. 설정에서 넣어 주세요.');
      const ko = await translate(sync, { title, onProgress: (a, b) => st.now(1, `${a} / ${b}줄`) });
      speak = sync.map((c, i) => ({ start: c.start, end: c.end, ko: ko[i] }));
      st.done(1, '번역함');
    } else st.done(1, '한국어 자막 그대로');

    at = 2; st.now(2);
    await ensureAsr((a, b) => st.now(2, mb(a, b)));
    st.done(2);

    at = 3; st.now(3);
    const pack = { id: newId(), title: title || (yt ? '유튜브 ' + youtubeId(yt) : fo.name), lang: $('lang').value, sync, speak, hint: state.photo && state.photo.position_seconds >= 0 ? state.photo.position_seconds : null };
    savePack(pack);
    st.done(3);
    drawPacks();
    openPack(pack);
    start(true); // 누르지 않아도 바로 통역을 시작해 본다(기기가 누름을 요구하면 「시작」 단추가 남는다)
  } catch (e) {
    st.fail(at);
    err.textContent = e.message;
    if (e.badKey) openSettings('key');
    else if (e.openSet || e.needKey) openSettings('subKey');
  } finally { $('go').disabled = false; onNotice(null); state.busy = false; }
}
$('go').addEventListener('click', () => prepare(false));

// ---------- 재생 ----------
function show(id) {
  for (const s of ['home', 'play']) $(s).classList.toggle('hide', s !== id);
  window.scrollTo(0, 0);
  id === 'play' ? state.viz.start() : state.viz.stop();
}

function openPack(pack) {
  if (!pack) return;
  state.mode = 'pack';
  $('play').classList.remove('live');
  $('langTag').textContent = '';
  state.pack = pack;
  $('pTitle').textContent = pack.title;
  $('ko').textContent = ''; $('orig').textContent = '';
  $('playErr').textContent = '';
  $('playMsg').textContent = '이어폰을 끼고, 휴대폰을 TV 스피커 가까이에 두세요.';
  $('clock').textContent = '';
  setPill('준비', '');
  state.viz.setState('idle');
  show('play');
}

function setPill(text, cls) { const p = $('pill'); if (p.textContent !== text) p.textContent = text; p.className = cls; }

const sp = state.speaker;
sp.onLine = (c) => {
  const ko = $('ko');
  ko.textContent = c ? c.ko : '';
  ko.classList.remove('in');
  if (!c) { $('orig').textContent = ''; return; }
  void ko.offsetWidth; ko.classList.add('in'); // 줄이 바뀔 때마다 떠오르는 움직임
  const o = state.pack.sync.find((s) => s.end > c.start && s.start < c.end + 0.01);
  $('orig').textContent = o ? o.text : '';
};
function drawRate() {
  const r = $('rate');
  sp.rate = +r.value;
  $('rateV').textContent = sp.rate.toFixed(2).replace(/0$/, '');
  r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min)) * 100 + '%');
}
$('rate').addEventListener('input', drawRate);
drawRate();
$('sound').addEventListener('change', () => { sp.sound = $('sound').checked; if (!sp.sound && window.speechSynthesis) speechSynthesis.cancel(); });
function shift(d) {
  sp.shift = +(sp.shift + d).toFixed(1);
  $('shiftMsg').textContent = sp.shift === 0 ? '통역 시각 그대로' : sp.shift < 0 ? `통역을 ${(-sp.shift).toFixed(1)}초 빠르게` : `통역을 ${sp.shift.toFixed(1)}초 늦게`;
}
$('earlier').onclick = () => shift(-0.2);
$('later').onclick = () => shift(+0.2);

const LABEL = { search: ['위치 찾는 중', 'search'], locked: ['통역 중', 'locked'], hold: ['잠시 멈춤', 'hold'] };

async function start(auto) {
  if (state.engine) return;
  const errEl = $('playErr');
  errEl.textContent = '';
  $('startBtn').disabled = true;
  const said = sp.warmup(); // 누른 순간에 목소리를 깨워 둔다("통역을 시작합니다")
  try {
    $('playMsg').textContent = '소리 알아듣기를 준비하고 있습니다';
    const asr = await ensureAsr((a, b) => { $('playMsg').textContent = `소리 알아듣기를 준비하고 있습니다 · ${mb(a, b)}`; });
    await said; // 앱의 첫 말이 끝난 뒤에 마이크를 켠다 — 제 목소리를 TV 소리로 잘못 듣지 않게
    const mic = new Mic();
    await mic.start();
    state.mic = mic;
    state.viz.setAnalyser(mic.analyser);
    const hint = state.pack.hint > 5 ? state.pack.hint : 0; // 사진에 재생 위치가 보였으면 거기서부터로 본다
    const engine = new Engine({ pack: state.pack, mic, asr, speaker: sp, fromStart: $('fromStart').checked, startAt: hint });
    state.engine = engine;
    engine.onState = (s) => {
      const waiting = s.state === 'search' && engine.fromStart && !engine._started;
      const [text, cls] = LABEL[s.state];
      setPill(waiting ? '영상을 트세요' : s.state === 'locked' && s.tentative ? '맞춰 보는 중' : text, cls);
      state.viz.setState(s.state);
      $('clock').textContent = s.media != null ? fmt(s.media) : '';
      if (s.state === 'locked' && !s.tentative) $('playMsg').textContent = '';
      // 30초 넘게 들었는데도 위치를 못 잡았으면, 왜 그런지 화면에 알린다
      if (s.state === 'search' && s.heardSec > 30 && !waiting) {
        $('playMsg').textContent = s.level < 0.0006 && !engine.stats.heardAll ? 'TV 소리가 마이크에 거의 들어오지 않습니다. 휴대폰을 TV 스피커 가까이에 두세요.'
          : !engine.stats.heardAll ? '소리는 들리지만 말소리를 알아듣지 못하고 있습니다. 휴대폰을 TV 스피커 가까이에 두세요.'
          : '말소리는 들리지만 준비한 대사와 맞는 곳을 찾지 못했습니다. 다른 영상이 아닌지 봐 주세요.';
      }
      // 마이크 소리가 끊겼으면 한 번은 스스로 다시 켠다
      // 마이크가 10초 넘게 끊겨도 통역은 시계로 계속한다 — 다만 영상을 멈추거나 건너뛴 것은 알아채지 못한다
      errEl.textContent = s.micDead ? '마이크 소리가 끊겼습니다. 통역은 계속하지만, 영상을 멈추거나 건너뛰면 「그만」을 눌렀다가 「시작」을 다시 눌러 주세요.' : '';
      $('diag').textContent = `소리 ${Math.round(s.heardSec)}초 · 크기 ${(s.level * 1000).toFixed(1)} · 알아듣기 ${engine.stats.runs}회 · 한 번에 ${(engine.stats.ms / 1000).toFixed(1)}초 · 들은 낱말 ${engine.stats.heard}(모두 ${engine.stats.heardAll || 0}) · 맞은 낱말 ${engine.stats.matched} · 띄운 줄 ${sp.log.length} · 소리 난 줄 ${sp.started} · 목소리 ${sp.mode === 'google' ? '구글' : '기기'} · 마이크 끊김 ${engine.mic.gaps}회${sp.lastError ? ' · 목소리 오류 ' + sp.lastError : ''}${engine.error ? ' · 오류 ' + engine.error : ''}`;
    };
    engine.start();
    try { state.awake = keepAwake(mic.ctx); } catch { /* 못 쓰는 기기 */ }
    setTimeout(armDim, 0);
    try { state.wake = await navigator.wakeLock.request('screen'); } catch { /* 화면 켜짐 유지를 못 쓰는 기기 */ }
    $('playMsg').textContent = !$('fromStart').checked ? '영상을 트세요. 말소리를 몇 초 들으면 위치를 잡습니다.' : hint ? `이제 영상을 트세요 (${fmt(hint)} 근처부터로 봅니다).` : '이제 영상을 처음부터 트세요.';
    // 목소리가 실제로 나왔는지 본다 — 기기가 누름을 요구해 막았으면 단추를 보여 준다
    setTimeout(() => { if (state.engine === engine && sp.sound && sp.started === 0) $('voiceBtn').classList.remove('hide'); }, 3500);
    $('startBtn').classList.add('hide'); $('stopBtn').classList.remove('hide'); $('fromStartRow').classList.add('hide');
  } catch (e) {
    $('playMsg').textContent = '';
    if (state.mic) { try { state.mic.stop(); } catch { /* 이미 꺼짐 */ } state.mic = null; }
    if (auto) $('playMsg').textContent = '준비가 끝났습니다. 아래 「시작」을 한 번 눌러 주세요.'; // 저절로 시작하지 못한 것은 오류가 아니다
    else errEl.textContent = /Permission|NotAllowed/i.test(String(e)) ? '마이크를 쓸 수 없습니다. 브라우저에서 마이크를 허용해 주세요.' : '시작하지 못했습니다. ' + e.message;
  } finally { $('startBtn').disabled = false; }
}

function stop() {
  if (state.awake) { state.awake.stop(); state.awake = null; }
  clearTimeout(dimTimer); $('dim').classList.add('hide'); clearInterval(dimMove);
  state.engine && state.engine.stop();
  state.mic && state.mic.stop();
  state.wake && state.wake.release().catch(() => {});
  state.engine = null; state.mic = null; state.wake = null;
  state.viz.setAnalyser(null); state.viz.setState('idle');
  $('stopBtn').classList.add('hide'); $('startBtn').classList.remove('hide'); $('fromStartRow').classList.remove('hide');
  setPill('준비', '');
  $('clock').textContent = '';
  $('playMsg').textContent = ''; $('diag').textContent = '';
  $('voiceBtn').classList.add('hide');
}

$('startBtn').onclick = () => (state.mode === 'live' ? startLive(false) : start(false));
$('voiceBtn').onclick = () => { sp.mode = 'google'; sp.fails = 0; sp.warmup(); $('voiceBtn').classList.add('hide'); };
$('stopBtn').onclick = () => (state.mode === 'live' ? stopLive() : stop());
$('back').onclick = () => { state.mode === 'live' ? stopLive() : stop(); drawPacks(); show('home'); };

// ---------- 바로 통역 ----------
const LIVE_LABEL = { connecting: ['연결하는 중', 'search'], listening: ['듣는 중', 'locked'], speaking: ['통역 중', 'locked'], reconnecting: ['다시 잇는 중', 'search'] };
$('autoLive').checked = localStorage.getItem('tvdub.autoLive') === '1';
$('autoLive').addEventListener('change', () => localStorage.setItem('tvdub.autoLive', $('autoLive').checked ? '1' : '0'));
$('liveVol').addEventListener('input', () => {
  const r = $('liveVol');
  r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min)) * 100 + '%');
  if (state.live && state.live.gain) state.live.gain.gain.value = +r.value;
});
$('liveVol').dispatchEvent(new Event('input'));

function openLive() {
  state.mode = 'live';
  $('play').classList.add('live');
  $('pTitle').textContent = '바로 통역';
  $('langTag').textContent = '';
  $('ko').textContent = ''; $('orig').textContent = '';
  $('playErr').textContent = ''; $('playMsg').textContent = '';
  $('clock').textContent = '';
  setPill('준비', '');
  state.viz.setState('idle');
  show('play');
}

async function startLive(auto) {
  if (state.live) return;
  const errEl = $('playErr');
  errEl.textContent = '';
  if (!getKey()) {
    $('playMsg').textContent = '';
    errEl.textContent = '바로 통역에는 구글 키가 필요합니다. 설정을 열어 두었으니 키를 넣고 「시작」을 눌러 주세요.';
    openSettings('key');
    return;
  }
  $('startBtn').disabled = true;
  $('playMsg').textContent = '마이크를 켜고 있습니다';
  try {
    const mic = new Mic();
    // 스피커로 들을 때는 통역 소리가 마이크로 되돌아오는 것을 기기가 지워 주게 한다. 이어폰이면 그럴 필요가 없어 마이크 소리를 있는 그대로 받는다.
    await mic.start({ cancelEcho: !$('earMode').checked });
    state.mic = mic;
    state.viz.setAnalyser(mic.analyser);
    // 목소리: 기본은 정해 둔 목소리 하나(오래 들어도 한결같음). 스위치를 켜면 말하는 사람의 목소리를 따라 한다.
    // 깊은 통역(기본): 맥락에 맞는 의역, 조금 늦음. 이번에 깊은 통역이 안 됐으면(되돌아옴) 빠른 통역으로.
    const mode = $('deepMode').checked && !state.fastOnly ? 'deep' : 'fast';
    const live = new LiveDub({ key: getKey(), mic, mode, mount: $('miniSlot'), voice: mode === 'fast' && $('mimic').checked ? '' : 'Kore', title: $('liveTitle').value.trim() });
    live.gain && (live.gain.gain.value = +$('liveVol').value);
    live.onState = (s) => {
      const [text, cls] = LIVE_LABEL[s] || LIVE_LABEL.connecting;
      setPill(text, cls);
      state.viz.setState(s === 'speaking' || s === 'listening' ? 'locked' : 'search');
      if ((s === 'listening' || s === 'speaking') && !(state.pinMsg > Date.now())) $('playMsg').textContent = live.got ? '' : live.mode === 'deep' ? '영상을 트세요. 한 문장이 끝날 때마다 통역합니다.' : '영상을 트세요. 말이 들리면 곧바로 통역합니다.';
    };
    live.onLang = (code) => {
      // 알아챈 언어를 한국어 이름으로 보여 준다(예: 일본어 → 한국어)
      let name = code;
      try { name = new Intl.DisplayNames(['ko'], { type: 'language' }).of(code.split('-')[0]) || code; } catch { /* 이름을 모르는 기기 */ }
      $('langTag').textContent = /^ko/i.test(code) ? '' : `${name} → 한국어`;
    };
    live.onText = ({ ko, src }) => {
      const el = $('ko');
      if (el.textContent !== ko) el.textContent = ko;
      $('orig').textContent = src;
      if (ko && !(state.pinMsg > Date.now())) $('playMsg').textContent = ''; // 알려 둔 안내는 잠깐 남겨 둔다
    };
    live.onHint = () => { $('playMsg').textContent = '통역 소리가 마이크로 되돌아와 같은 말이 되풀이되어 잠깐 끊었습니다. 이어폰을 끼거나 통역 소리를 줄이면 깨끗해집니다.'; };
    live.onError = (text, kind) => {
      stopLive();
      errEl.textContent = text;
      if (kind === 'badKey') openSettings('key');
    };
    // 깊은 통역이 안 되면 멈추지 않고 빠른 통역으로 바꿔 이어 간다(이번에 앱을 켜 둔 동안)
    live.onFallback = (why) => {
      stopLive();
      state.fastOnly = true;
      startLive(true).then(() => { $('playMsg').textContent = `${why} 빠른 통역으로 바꿨습니다.`; state.pinMsg = Date.now() + 10000; });
    };
    live.start();
    setTimeout(armDim, 0);
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: '바로 통역', artist: 'TV 통역', artwork: [{ src: './icon-512.png', sizes: '512x512', type: 'image/png' }] });
        navigator.mediaSession.playbackState = 'playing';
        for (const act of ['pause', 'stop']) navigator.mediaSession.setActionHandler(act, () => stopLive());
      } catch { /* 잠금 화면 표시를 못 쓰는 기기 */ }
    }
    live.gain.gain.value = +$('liveVol').value;
    state.live = live;
    const t0 = Date.now();
    state.liveTimer = setInterval(() => {
      $('clock').textContent = fmt((Date.now() - t0) / 1000);
      const since = live.lastTurnAt ? Math.round((performance.now() - live.lastTurnAt) / 1000) + '초 전' : '아직 없음';
      $('diag').textContent = `${live.mode === 'deep' ? (live.lean ? `깊은 통역(줄인 설정 — 처음 설정 거절 ${live.leanWhy})` : '깊은 통역') : '빠른 통역'} · 통역 차례 ${live.turns}번(마지막 ${since}, 말 끝 대신 알림 ${live.ends}번) · 보낸 소리 ${Math.round(live.sent / 25)}초 · 통역 글 ${live.koChars}자 · 받은 음성 ${live.played.toFixed(0)}초 · 끝까지 튼 음성 ${live.ended.toFixed(0)}초 · 소리 장치 ${mic.ctx.state === 'running' ? '정상' : mic.ctx.state}(멈춤 ${live.stalls}회) · 내보내는 길 ${live.route === 'element' ? (live.awake && live.awake.hasVideo ? '영상 칸' : '소리 칸') : '바로'}${live.awake && !live.awake.ok() ? '(멈춤)' : ''} · 다시 이음 ${live.reconnects}회 · 밀림 ${live.behind.toFixed(1)}초(긴 쉼 줄임 ${live.skipSec.toFixed(0)}초, 지난 구절 버림 ${live.dropSec.toFixed(0)}초) · 되풀이 끊음 ${live.loops}회 · 목소리 ${live.voice ? '정해 둔 것' : live.voiceRefused ? '따라 하기(정한 목소리 거절됨)' : '따라 하기'} · 마이크 끊김 ${mic.gaps}회 · 소리 키움 ${mic.auto.toFixed(1)}배`;
    }, 500);
    try { state.wake = await navigator.wakeLock.request('screen'); } catch { /* 화면 켜짐 유지를 못 쓰는 기기 */ }
    if (localStorage.getItem('tvdub.autoLive') == null) { localStorage.setItem('tvdub.autoLive', '1'); $('autoLive').checked = true; } // 한 번 써 보면, 다음부터는 앱을 열 때 바로 시작한다
    $('playMsg').textContent = '통역 서버에 연결하고 있습니다';
    $('startBtn').classList.add('hide'); $('stopBtn').classList.remove('hide');
  } catch (e) {
    $('playMsg').textContent = '';
    if (auto) $('playMsg').textContent = '아래 「시작」을 한 번 눌러 주세요.'; // 저절로 시작하지 못한 것은 오류가 아니다
    else errEl.textContent = /Permission|NotAllowed/i.test(String(e)) ? '마이크를 쓸 수 없습니다. 마이크를 허용해 주세요.' : '시작하지 못했습니다. ' + e.message;
  } finally { $('startBtn').disabled = false; }
}

function stopLive() {
  clearInterval(state.liveTimer);
  clearTimeout(dimTimer); $('dim').classList.add('hide'); clearInterval(dimMove);
  if ('mediaSession' in navigator) { try { navigator.mediaSession.playbackState = 'none'; } catch { /* 못 쓰는 기기 */ } }
  state.live && state.live.stop();
  state.mic && state.mic.stop();
  state.wake && state.wake.release().catch(() => {});
  state.live = null; state.mic = null; state.wake = null;
  state.viz.setAnalyser(null); state.viz.setState('idle');
  $('stopBtn').classList.add('hide'); $('startBtn').classList.remove('hide');
  setPill('준비', '');
  $('playMsg').textContent = ''; $('diag').textContent = '';
}

// ---- 검은 화면(절전처럼) ----
// 휴대폰을 잠그면 아이폰이 웹앱의 마이크를 끊어 통역이 멈춘다. 그래서 잠그는 대신, 화면을 켜 둔 채 검게 만든다.
$('autoDim').checked = localStorage.getItem('tvdub.dim') !== '0';
$('autoDim').addEventListener('change', () => { localStorage.setItem('tvdub.dim', $('autoDim').checked ? '1' : '0'); armDim(); });
let dimTimer = 0, dimMove = 0;
function wake() {
  $('dim').classList.add('hide');
  clearInterval(dimMove);
  if (!$('play').classList.contains('hide')) state.viz.start();
  armDim();
}
function goDim() {
  if (!state.live && !state.engine) return;
  $('dim').classList.remove('hide');
  state.viz.stop(); // 안 보이는 그림은 그리지 않는다
  let k = 0;
  dimMove = setInterval(() => { k++; $('dimText').style.transform = `translate(${(k % 5 - 2) * 14}px, ${(k % 3 - 1) * 18}px)`; }, 60000); // 한자리에 오래 떠 있지 않게 조금씩 옮긴다
}
function armDim() {
  clearTimeout(dimTimer);
  if (!$('autoDim').checked || (!state.live && !state.engine)) return;
  dimTimer = setTimeout(goDim, +(localStorage.getItem('tvdub.dimMs') || 30000)); // (시험할 때만 시간을 줄인다)
}
$('dim').addEventListener('click', wake);
document.addEventListener('pointerdown', (e) => { if (e.target !== $('dim') && !$('dim').contains(e.target)) armDim(); }, true);

// 작은 창으로 띄우기 — 떠 있는 동안에는 다른 앱을 써도 통역이 따라온다(되는 기기에서)
$('pipBtn').onclick = async () => {
  const a = state.live && state.live.awake;
  if (!a) { $('playMsg').textContent = '통역을 시작한 뒤에 눌러 주세요.'; return; }
  const ok = await a.float();
  $('playMsg').textContent = ok ? '작은 창이 떴습니다. 이제 다른 앱을 써도 됩니다.' : '이 기기에서는 작은 창을 띄우지 못했습니다.';
};

// 보고 있는 작품(선택): 통역 모델에게 알려 주면 이름·용어가 정확해진다. 연결할 때 정해지므로 바꾸면 다시 잇는다.
$('liveTitle').value = localStorage.getItem('tvdub.liveTitle') || '';
$('liveTitle').addEventListener('change', () => {
  localStorage.setItem('tvdub.liveTitle', $('liveTitle').value.trim());
  if (state.live) { stopLive(); startLive(false); }
});

// 판 34: 깊은 통역이 진짜 모델에서 엉망이라(대표님 12/20) 기본을 다시 빠른 통역으로. 깊은 통역은 켜야만 쓴다.
$('deepMode').checked = localStorage.getItem('tvdub.deep') === '1';
$('deepMode').addEventListener('change', () => {
  localStorage.setItem('tvdub.deep', $('deepMode').checked ? '1' : '0');
  state.fastOnly = false;
  if (state.live) { stopLive(); startLive(false); }
});

$('mimic').checked = localStorage.getItem('tvdub.mimic') === '1';
$('mimic').addEventListener('change', () => {
  localStorage.setItem('tvdub.mimic', $('mimic').checked ? '1' : '0');
  if (state.live) { stopLive(); startLive(false); } // 목소리는 연결할 때 정해지므로 다시 잇는다
});

$('earMode').checked = localStorage.getItem('tvdub.ear') === '1';
$('earMode').addEventListener('change', () => {
  localStorage.setItem('tvdub.ear', $('earMode').checked ? '1' : '0');
  if (state.live) { stopLive(); startLive(false); } // 듣는 방법이 바뀌면 마이크를 다시 켠다
});
$('liveBtn').onclick = () => { openLive(); startLive(false); };


// ---------- 꾸러미를 주소로 불러오기(점검·시험용): ?pack=<json 주소> ----------
const q = new URLSearchParams(location.search);
if (q.get('pack')) {
  fetch(q.get('pack')).then((r) => r.json()).then((p) => { savePack(p); drawPacks(); openPack(p); }).catch((e) => { $('prepErr').textContent = '꾸러미를 불러오지 못했습니다. ' + e.message; });
}

// ---------- 다른 기기로 키 보내기 / 받은 링크에서 키 넣기 ----------
// 키는 주소의 # 뒤에 싣는다 — 이 부분은 서버로 전송되지 않는다.
$('shareKeys').onclick = async () => {
  if (!getKey()) { $('shareMsg').textContent = '보낼 구글 키가 없습니다. 먼저 이 기기에 키를 넣어 주세요.'; return; }
  const h = new URLSearchParams({ k: getKey() });
  if (getSubKey()) h.set('s', getSubKey());
  const url = `${location.origin}${location.pathname}#${h}`;
  try {
    if (navigator.share) { await navigator.share({ title: 'TV 통역', text: 'TV 통역 — 이 링크를 열면 키가 저절로 들어갑니다.', url }); $('shareMsg').textContent = '보냈습니다. 다른 기기에서 그 링크를 열면 됩니다.'; }
    else { await navigator.clipboard.writeText(url); $('shareMsg').textContent = '링크를 복사했습니다. 다른 기기로 보내서 열면 됩니다.'; }
  } catch { $('shareMsg').textContent = '보내지 않았습니다.'; }
};
{
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('k')) {
    setKey(h.get('k')); $('key').value = getKey();
    if (h.get('s')) { setSubKey(h.get('s')); $('subKey').value = getSubKey(); }
    history.replaceState(null, '', location.pathname + location.search); // 주소에서 키를 지운다
    $('prepErr').textContent = '';
    const n = document.createElement('p');
    n.className = 'note good'; n.style.textAlign = 'center';
    n.textContent = '받은 링크에서 키를 넣었습니다. 바로 쓰시면 됩니다.';
    $('liveBtn').after(n);
  }
}

// ---------- 켤 때 ----------
// 새 판이 있는지 먼저 보고, 아니면 설정해 둔 대로 바로 통역을 시작한다
(async () => {
  if (await hintUpdate()) return;
  if (!q.get('pack') && localStorage.getItem('tvdub.autoLive') === '1' && getKey() && !state.live && !state.engine) { openLive(); startLive(true); }
})();
