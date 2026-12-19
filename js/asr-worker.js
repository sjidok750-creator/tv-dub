// 음성 인식(Whisper)을 화면과 따로 돌린다. 모델은 처음 한 번 받아 브라우저에 저장된다.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;
let asr = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      asr = await pipeline('automatic-speech-recognition', m.model, {
        dtype: 'q8',
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
        },
      });
      self.postMessage({ type: 'ready', id: m.id });
    } else if (m.type === 'run') {
      const t0 = performance.now();
      const opt = { return_timestamps: 'word', task: 'transcribe' };
      if (m.lang) opt.language = m.lang;
      const out = await asr(m.audio, opt);
      self.postMessage({ type: 'result', id: m.id, chunks: out.chunks || [], ms: performance.now() - t0 });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};
