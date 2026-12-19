// 통역 중에 휴대폰이 스스로 잠기지 않게 한다.
// 화면을 켜 두라는 요청(wakeLock)은 홈 화면에 추가한 앱에서 듣지 않는 아이폰이 있다.
// 그래서 휴대폰이 '영상을 보는 중'이라고 여기도록, 소리와 함께 아주 작은 그림을 영상 칸으로 계속 흘려보낸다
// (영상 통화 중에는 화면이 잠기지 않는 것과 같은 이치).

/**
 * ctx = 소리 장치(AudioContext). audio = 이 영상 칸으로 내보낼 소리 흐름(MediaStream) — 없으면 무음을 만든다.
 * 반환 {el, stop(), ok()}  el = 영상 칸(소리도 여기서 난다), ok() = 지금 재생되고 있는가
 */
export function keepAwake(ctx, audio) {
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
  let timer = 0;
  try {
    const cv = document.createElement('canvas');
    cv.width = 16; cv.height = 16;
    const g2 = cv.getContext('2d');
    let flip = false;
    const paint = () => { flip = !flip; g2.fillStyle = flip ? '#000000' : '#020202'; g2.fillRect(0, 0, 16, 16); };
    paint();
    videoTracks = cv.captureStream(2).getVideoTracks();
    timer = setInterval(paint, 500); // 그림이 계속 바뀌어야 흐름이 살아 있다
  } catch { /* 그림 흐름을 못 만드는 기기 — 소리만 내보낸다 */ }

  const el = document.createElement(videoTracks.length ? 'video' : 'audio');
  el.setAttribute('playsinline', '');
  el.playsInline = true;
  el.autoplay = true;
  el.muted = false;
  el.srcObject = new MediaStream([...audioTracks, ...videoTracks]);
  el.style.cssText = 'position:fixed; left:0; bottom:0; width:2px; height:2px; opacity:.01; pointer-events:none; z-index:-1';
  document.body.appendChild(el);
  return {
    el,
    hasVideo: videoTracks.length > 0,
    ok: () => !el.paused && !el.ended,
    stop() {
      clearInterval(timer);
      for (const f of made) f();
      for (const t of videoTracks) { try { t.stop(); } catch { /* 이미 멈춤 */ } }
      try { el.pause(); el.srcObject = null; el.remove(); } catch { /* 이미 치움 */ }
    },
  };
}
