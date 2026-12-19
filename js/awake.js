// 통역 중에 휴대폰이 스스로 잠기지 않게 하고, 다른 앱을 쓸 때는 작은 창으로 따라가게 한다.
//
// 화면을 켜 두라는 요청(wakeLock)은 홈 화면에 추가한 앱에서 듣지 않는 아이폰이 있다.
// 그래서 휴대폰이 '영상을 보는 중'이라고 여기도록, 소리와 함께 그림(통역 자막)을 영상 칸으로 계속 흘려보낸다
// (영상 통화 중에는 화면이 잠기지 않는 것과 같은 이치).
// 이 영상 칸은 작은 창(화면 속 화면)으로 띄울 수 있다 — 작은 창이 떠 있는 동안에는 다른 앱을 써도 앱이 계속 돈다.

const W = 640, H = 360;

/**
 * ctx = 소리 장치(AudioContext). audio = 이 영상 칸으로 내보낼 소리 흐름(MediaStream) — 없으면 무음을 만든다.
 * mount = 영상 칸을 보여 줄 자리(없으면 보이지 않게 둔다).
 * 반환 {el, hasVideo, ok(), draw(글), float(), stop()}
 */
export function keepAwake(ctx, audio, mount) {
  const made = [];
  let audioTracks = audio ? audio.getAudioTracks() : [];
  if (!audioTracks.length) { // 소리가 있어야 '재생 중'으로 쳐 주는 기기가 있다 — 들리지 않는 소리를 만든다
    const dest = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    g.gain.value = 0.0001;
    osc.connect(g).connect(dest);
    osc.start();
    made.push(() => { try { osc.stop(); } catch { /* 이미 멈춤 */ } });
    audioTracks = dest.stream.getAudioTracks();
  }

  let videoTracks = [];
  let timer = 0, text = '', small = 'TV 통역', flip = false, g2 = null;
  const paint = () => {
    if (!g2) return;
    flip = !flip;
    g2.fillStyle = '#000';
    g2.fillRect(0, 0, W, H);
    // 통역 자막: 가운데에 크게, 길면 줄을 바꾼다
    g2.fillStyle = '#f5f2ea';
    g2.textAlign = 'center'; g2.textBaseline = 'middle';
    g2.font = '700 40px -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    const lines = [];
    let cur = '';
    for (const word of String(text).split(' ')) {
      const next = cur ? cur + ' ' + word : word;
      if (g2.measureText(next).width > W - 60 && cur) { lines.push(cur); cur = word; } else cur = next;
    }
    if (cur) lines.push(cur);
    const show = lines.slice(-4);
    show.forEach((ln, i) => g2.fillText(ln, W / 2, H / 2 - 14 + (i - (show.length - 1) / 2) * 52));
    g2.fillStyle = 'rgba(255,181,71,.9)';
    g2.font = '600 22px -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
    g2.fillText(small, W / 2, H - 30);
    g2.fillStyle = flip ? '#000' : '#030303'; // 그림이 계속 바뀌어야 흐름이 살아 있다
    g2.fillRect(0, 0, 2, 2);
  };
  try {
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    g2 = cv.getContext('2d');
    paint();
    videoTracks = cv.captureStream(5).getVideoTracks();
    timer = setInterval(paint, 400);
  } catch { g2 = null; /* 그림 흐름을 못 만드는 기기 — 소리만 내보낸다 */ }

  const el = document.createElement(videoTracks.length ? 'video' : 'audio');
  el.setAttribute('playsinline', '');
  el.setAttribute('autopictureinpicture', ''); // 앱을 나가면 저절로 작은 창이 되게(되는 기기에서만)
  el.playsInline = true;
  el.autoplay = true;
  el.muted = false;
  try { el.autoPictureInPicture = true; } catch { /* 모르는 브라우저 */ }
  el.srcObject = new MediaStream([...audioTracks, ...videoTracks]);
  if (mount) { el.className = 'mini'; mount.replaceChildren(el); }
  else { el.style.cssText = 'position:fixed; left:0; bottom:0; width:2px; height:2px; opacity:.01; pointer-events:none; z-index:-1'; document.body.appendChild(el); }

  return {
    el,
    hasVideo: videoTracks.length > 0,
    ok: () => !el.paused && !el.ended,
    /** 작은 창에 보여 줄 글을 바꾼다 */
    draw(ko, label) { text = ko || ''; if (label) small = label; paint(); },
    /** 작은 창으로 띄운다(사용자가 누른 순간에 불러야 한다). 띄웠으면 true */
    async float() {
      try {
        if (el.webkitSupportsPresentationMode && el.webkitSupportsPresentationMode('picture-in-picture')) { el.webkitSetPresentationMode('picture-in-picture'); return true; }
        if (el.requestPictureInPicture) { await el.requestPictureInPicture(); return true; }
      } catch { /* 거절됨 */ }
      return false;
    },
    floating: () => (el.webkitPresentationMode ? el.webkitPresentationMode === 'picture-in-picture' : document.pictureInPictureElement === el),
    stop() {
      clearInterval(timer);
      try { if (document.pictureInPictureElement === el) document.exitPictureInPicture(); else if (el.webkitPresentationMode === 'picture-in-picture') el.webkitSetPresentationMode('inline'); } catch { /* 이미 닫힘 */ }
      for (const f of made) f();
      for (const t of videoTracks) { try { t.stop(); } catch { /* 이미 멈춤 */ } }
      try { el.pause(); el.srcObject = null; el.remove(); } catch { /* 이미 치움 */ }
    },
  };
}
