// 들은 말(음성 인식 결과)이 자막의 어디인지 찾는다.
// 브라우저와 Node(시험) 양쪽에서 쓰는 순수 모듈 — DOM·네트워크 없음.

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/;

/** 글을 대조 단위로 나눈다. 띄어 쓰는 언어는 낱말, 한중일 글자는 한 글자씩. */
export function tokenize(text) {
  const out = [];
  const s = String(text || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)|<[^>]*>|♪[^♪]*♪?/g, ' ') // [음악], (웃음), 태그, 노래 가사 표시
    .replace(/['’`]/g, '');
  let cur = '';
  for (const ch of s) {
    if (CJK.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
      out.push(ch);
    } else if (/[\p{L}\p{N}]/u.test(ch)) {
      cur += ch;
    } else if (cur) {
      out.push(cur); cur = '';
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 자막 색인. cues = [{start, end, text}] (초, 원어 대사).
 * 각 낱말에 시각을 준다 — 자막 한 줄 안에서는 글자 위치에 비례해 나눈다.
 */
export function buildIndex(cues) {
  const words = [];   // 낱말
  const times = [];   // 그 낱말이 들릴 시각(초)
  const cueOf = [];   // 몇 번째 자막 줄인지
  cues.forEach((c, ci) => {
    const toks = tokenize(c.text);
    const n = toks.length;
    if (!n) return;
    const dur = Math.max(0.2, c.end - c.start);
    // 줄 길이가 말 길이보다 길게 잡힌 자막이 많다 — 낱말당 0.45초를 넘겨 늘이지 않는다.
    const span = Math.min(dur, n * 0.45);
    for (let k = 0; k < n; k++) {
      words.push(toks[k]);
      times.push(c.start + span * (k / n));
      cueOf.push(ci);
    }
  });
  const pos = new Map();
  words.forEach((w, i) => {
    let a = pos.get(w);
    if (!a) pos.set(w, (a = []));
    a.push(i);
  });
  const N = words.length || 1;
  const idf = new Map();
  for (const [w, a] of pos) idf.set(w, Math.log(1 + N / a.length));
  return { words, times, cueOf, pos, idf, N };
}

/**
 * 들은 낱말 열이 색인의 어디와 겹치는지 찾는다(대각선 투표).
 * opts.center/radius(초)를 주면 그 시각 근처만 본다.
 * 반환: null 또는 {pairs:[{j, p}], matched, total, score, second, ratio}
 */
export function matchWords(index, heard, opts = {}) {
  const k = heard.length;
  if (k < 2) return null;
  const { pos, idf, times } = index;
  const lo = opts.center != null ? opts.center - opts.radius : -Infinity;
  const hi = opts.center != null ? opts.center + opts.radius : Infinity;
  const SLACK = 2;
  const votes = new Map(); // 대각선 d = p - j → 점수
  const hits = [];
  for (let j = 0; j < k; j++) {
    const a = pos.get(heard[j]);
    if (!a) continue;
    const w = idf.get(heard[j]);
    for (const p of a) {
      const t = times[p];
      if (t < lo || t > hi) continue;
      const d = p - j;
      hits.push([j, p, d]);
      votes.set(d, (votes.get(d) || 0) + w);
    }
  }
  if (!hits.length) return null;
  // 낱말이 빠지거나 더 들어가도 견디게, 이웃 대각선을 합쳐서 본다.
  const band = (d) => {
    let s = 0;
    for (let e = -SLACK; e <= SLACK; e++) s += votes.get(d + e) || 0;
    return s;
  };
  let best = null, bestS = -1;
  for (const d of votes.keys()) {
    const s = band(d);
    if (s > bestS) { bestS = s; best = d; }
  }
  let second = 0;
  for (const d of votes.keys()) {
    if (Math.abs(d - best) <= k + SLACK) continue; // 같은 자리의 번짐은 경쟁자가 아니다
    const s = band(d);
    if (s > second) second = s;
  }
  // 가장 좋은 대각선에서 들은 낱말마다 한 짝씩
  const byJ = new Map();
  for (const [j, p, d] of hits) {
    if (Math.abs(d - best) > SLACK) continue;
    const old = byJ.get(j);
    if (old == null || Math.abs(p - j - best) < Math.abs(old - j - best)) byJ.set(j, p);
  }
  const pairs = [...byJ].map(([j, p]) => ({ j, p })).sort((a, b) => a.j - b.j);
  let score = 0;
  for (const { j } of pairs) score += idf.get(heard[j]);
  return {
    pairs, matched: pairs.length, total: k, score, second,
    ratio: second > 0 ? score / second : Infinity,
  };
}

/**
 * 들은 낱말들(각각 마이크에 들어온 시각이 붙음)을 자막에 대어 어긋남을 낸다.
 * delta = 실제 시각 − 영상 시각.  heard = [{w, t}]  (w = tokenize 를 거친 낱말, t = 초)
 * 반환: null 또는 {delta, media, matched, total, ratio, strong, deltas}
 */
export function locate(index, heard, opts = {}) {
  const m = matchWords(index, heard.map((h) => h.w), opts);
  if (!m) return null;
  const local = opts.center != null;
  const need = local ? Math.max(3, Math.ceil(m.total * 0.5)) : Math.max(5, Math.ceil(m.total * 0.45));
  if (m.matched < need) return null;
  if (m.ratio < (local ? 1.2 : 1.8)) return null;
  const deltas = m.pairs.map(({ j, p }) => heard[j].t - index.times[p]);
  const ds = [...deltas].sort((a, b) => a - b);
  const mid = m.pairs[m.pairs.length >> 1];
  return {
    delta: ds[ds.length >> 1],
    media: index.times[mid.p],
    matched: m.matched, total: m.total, ratio: m.ratio,
    strong: m.matched >= 6 && m.ratio >= 2,
    deltas, pairs: m.pairs,
  };
}

/** 음성 인식 결과(낱말별 시각)를 대조용 낱말 열로. chunks = [{text, timestamp:[s, e]}], base = 그 창이 시작한 실제 시각 */
export function timedTokens(chunks, base, winLen) {
  const out = [];
  let last = '';
  for (const c of chunks || []) {
    const s = c.timestamp && c.timestamp[0];
    if (s == null) continue;
    if (winLen && (s < 0.15 || s > winLen - 0.15)) continue; // 창 가장자리에서 잘린 말은 시각이 부정확하다
    const toks = tokenize(c.text);
    const key = toks.join(' ');
    if (key && key === last) continue; // 같은 말을 되풀이해 지어내는 경우
    last = key;
    for (const w of toks) out.push({ w, t: base + s });
  }
  if (winLen && out.length > winLen * 6) return []; // 사람이 낼 수 없는 속도 = 지어낸 말
  return out;
}

/** 영상 시각 a~b 사이에 대사가 차지하는 비율(0~1). 소리가 끊겼을 때 '조용한 장면'인지 '멈춤'인지 가르는 데 쓴다. */
export function speechShare(cues, a, b) {
  if (b <= a) return 0;
  let s = 0;
  for (const c of cues) {
    if (c.end <= a) continue;
    if (c.start >= b) break;
    s += Math.min(b, c.end) - Math.max(a, c.start);
  }
  return s / (b - a);
}
