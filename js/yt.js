// 제목으로 유튜브 영상을 찾는다. 유튜브는 브라우저에서 바로 검색할 길을 주지 않아,
// 유튜브 검색을 대신해 주는 공개 서버(Piped · Invidious)에 묻는다. 한 곳이 죽어 있으면 다음 곳으로.
const SERVERS = [
  { base: 'https://api.piped.private.coffee', kind: 'piped' },
  { base: 'https://pipedapi.ducks.party', kind: 'piped' },
  { base: 'https://invidious.f5.si', kind: 'invidious' },
];
const servers = () => {
  const one = localStorage.getItem('tvdub.ytapi'); // 시험용
  return one ? [{ base: one, kind: 'piped' }] : SERVERS;
};
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

async function ask(server, query) {
  const q = encodeURIComponent(query);
  const url = server.kind === 'piped' ? `${server.base}/search?q=${q}&filter=videos` : `${server.base}/api/v1/search?q=${q}&type=video`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 7000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    const j = await r.json();
    if (server.kind === 'piped') {
      return (j.items || []).filter((x) => x.type === 'stream' && !x.isShort)
        .map((x) => ({ id: (String(x.url).match(/v=([\w-]{11})/) || [])[1], title: x.title, by: x.uploaderName, sec: x.duration }));
    }
    return (Array.isArray(j) ? j : []).filter((x) => x.type === 'video').map((x) => ({ id: x.videoId, title: x.title, by: x.author, sec: x.lengthSeconds }));
  } catch { return null; } finally { clearTimeout(timer); }
}

/** 찾던 제목(사진에서 읽은 것이라 뒤가 잘렸을 수 있다)과 가장 맞는 영상을 고른다 */
export function pickVideo(list, title, channel) {
  const want = words(title);
  if (!want.length) return null;
  let best = null;
  (list || []).forEach((x, order) => {
    if (!x || !x.id) return;
    const have = new Set(words(x.title));
    const hit = want.filter((w) => have.has(w)).length / want.length; // 찾던 낱말 가운데 들어 있는 비율
    let score = hit * 10 - order * 0.3;
    if (channel && words(x.by).join('') && words(channel).join('').includes(words(x.by).join(''))) score += 2;
    if (hit >= 0.7 && (!best || score > best.score)) best = { ...x, score };
  });
  return best;
}

/** 제목(과 채널)으로 유튜브 영상을 찾는다. 반환 {id, title, by, sec} 또는 null */
export async function findYoutube(title, { channel = '' } = {}) {
  for (const s of servers()) {
    const list = await ask(s, channel ? `${title} ${channel}` : title);
    const hit = list && pickVideo(list, title, channel);
    if (hit) return hit;
    if (list && list.length && channel) { // 채널 이름이 방해했을 수 있다 — 제목만으로 한 번 더
      const again = await ask(s, title);
      const hit2 = again && pickVideo(again, title, channel);
      if (hit2) return hit2;
    }
  }
  return null;
}
