// 음성 인식 일꾼(asr-worker.js)을 부르는 쪽.
export const MODELS = {
  sturdy: 'onnx-community/whisper-base_timestamped', // 잡음에 강함, 느림
  light: 'onnx-community/whisper-tiny_timestamped',  // 빠름, 조용한 방에서만
};

export class Asr {
  constructor() {
    this.worker = new Worker(new URL('./asr-worker.js?v=36', import.meta.url), { type: 'module' });
    this.wait = new Map();
    this.seq = 0;
    this.busy = false;
    this.onProgress = null;
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') { this.onProgress && this.onProgress(m); return; }
      const w = this.wait.get(m.id);
      if (!w) return;
      this.wait.delete(m.id);
      m.type === 'error' ? w.reject(new Error(m.message)) : w.resolve(m);
    };
    this.worker.onerror = (e) => {
      for (const w of this.wait.values()) w.reject(new Error(e.message || '음성 인식 일꾼 오류'));
      this.wait.clear();
    };
  }

  _call(msg, transfer) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.wait.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer || []);
    });
  }

  load(model) { this.model = model; return this._call({ type: 'load', model }); }

  /** audio = Float32Array(16 kHz). 반환 {chunks:[{text, timestamp:[s,e]}], ms} */
  async run(audio, lang) {
    this.busy = true;
    try { return await this._call({ type: 'run', audio, lang }, [audio.buffer]); }
    finally { this.busy = false; }
  }

  close() { this.worker.terminate(); }
}
