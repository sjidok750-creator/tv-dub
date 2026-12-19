// 소리 크기로 'TV 소리가 나는가 / 끊겼는가'를 가린다. 0.5초 토막의 크기(RMS)를 넣는다.
export const QUIET_SEC = 3; // 이만큼 조용하면 끊긴 것으로 본다
export class SoundGate {
  constructor() { this.hist = []; this.quietRun = 0; this.silent = false; }
  /** rms 한 토막(0.5초)을 넣고, 상태가 바뀌면 'silent' 또는 'sound' 를 돌려준다. */
  push(rms) {
    this.hist.push(rms);
    if (this.hist.length > 120) this.hist.shift(); // 최근 60초
    const s = [...this.hist].sort((a, b) => a - b);
    const ref = s[Math.floor(s.length * 0.8)];
    const quiet = this.hist.length >= 8 && rms < ref * 0.2; // 평소 소리보다 14 dB 넘게 작다
    this.quietRun = quiet ? this.quietRun + 1 : 0;
    if (!this.silent && this.quietRun >= 6) { this.silent = true; return 'silent'; } // 3초 이어짐
    if (this.silent && !quiet) { this.silent = false; return 'sound'; }
    return null;
  }
}
export function rms(a, from = 0, to = a.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, to - from));
}
