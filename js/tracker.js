// 재생 위치 추적. delta = 실제 시각 − 영상 시각(초). 영상 시각 = 실제 시각 − delta.
// 상태: search(찾는 중) → locked(맞음) ⇄ hold(멈춤: 영상이 멈췄거나 놓침)
// 순수 모듈 — 시계는 밖에서 넘겨준다.

const AGREE = 1.2;      // 이 안이면 같은 위치로 본다(초)
const KEEP = 45;        // 최근 관측을 이만큼만 기억(초)
const LOST_AFTER = 25;  // 맞는 관측이 이만큼 없으면 놓친 것으로(초)

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

export class Tracker {
  constructor() {
    this.state = 'search';
    this.delta = null;
    this.good = [];        // 지금 위치와 맞는 관측 [{wall, delta}]
    this.rivals = [];      // 다른 위치를 가리키는 관측
    this.lastGood = null;  // 마지막으로 맞은 실제 시각
    this.pausedAt = null;  // 소리가 끊긴 실제 시각(영상 멈춤 추정)
    this.misses = 0;       // 말은 들리는데 지금 위치와 안 맞은 횟수(연속)
    this.log = [];
  }

  _note(wall, what) { this.log.push({ wall: +wall.toFixed(2), what }); }

  /** 지금 영상 시각. 맞지 않았으면 null. */
  media(wall) {
    if (this.delta == null) return null;
    if (this.pausedAt != null) return this.pausedAt - this.delta;
    return wall - this.delta;
  }

  /** 말해도 되는 상태인가 */
  get speaking() { return this.state === 'locked'; }

  /** 처음부터 본다고 했을 때: 첫 소리가 난 시각을 영상 0초로 임시로 잡는다(뒤에 대조로 확인). */
  assume(wall, mediaAt = 0) {
    if (this.state !== 'search') return;
    this.delta = wall - mediaAt;
    this.state = 'locked';
    this.tentative = true;
    this.lastGood = wall;
    this._note(wall, `임시 시작 ${mediaAt.toFixed(1)}초`);
  }

  /** 대조 결과 하나를 넣는다. obs = {wall, delta, strong} */
  observe(obs) {
    const { wall, delta, strong } = obs;
    if (this.delta != null && Math.abs(delta - this.delta) <= AGREE) this.misses = 0;
    this.good = this.good.filter((o) => wall - o.wall <= KEEP);
    this.rivals = this.rivals.filter((o) => wall - o.wall <= 20);

    if (this.delta != null && Math.abs(delta - this.delta) <= AGREE) {
      this.good.push({ wall, delta });
      this.delta = median(this.good.slice(-7).map((o) => o.delta));
      this.lastGood = wall;
      this.rivals = [];
      this.tentative = false;
      if (this.state !== 'locked') { this.state = 'locked'; this._note(wall, '다시 맞음'); }
      this.pausedAt = null;
      return;
    }

    // 지금 위치와 다른 곳을 가리킨다
    this.rivals.push({ wall, delta, strong });
    const same = this.rivals.filter((o) => Math.abs(o.delta - delta) <= AGREE);
    const enough = this.delta == null || this.tentative || this.state !== 'locked'
      ? (strong || same.length >= 2 || (this.tentative && obs.local)) // 못 잡았으면 강한 것 하나·둘 일치, 임시 상태면 근처 대조 하나로
      : same.length >= 2;              // 잡혀 있으면 둘이 일치해야 옮긴다
    if (enough) {
      const was = this.delta;
      this.delta = median(same.map((o) => o.delta));
      this.good = same.map((o) => ({ wall: o.wall, delta: o.delta }));
      this.rivals = [];
      this.lastGood = wall;
      this.tentative = false;
      this.pausedAt = null;
      this.state = 'locked';
      this._note(wall, was == null ? `위치 잡음 (영상 ${(wall - this.delta).toFixed(1)}초)` : `위치 옮김 ${(was - this.delta).toFixed(1)}초`);
    }
  }

  /**
   * 소리가 끊김. 그 구간에 대사가 있어야 했다면(expectSpeech) 말을 멈춘다.
   * 영상이 멈춘 것인지 조용한 장면인지는 아직 모른다 — 소리가 돌아올 때 가른다.
   */
  silence(wall, expectSpeech) {
    if (!expectSpeech) return;
    if (this.state !== 'locked' || this.pausedAt != null) return;
    this.pausedAt = wall;
    this.state = 'hold';
    this._note(wall, '소리 끊김 — 말 멈춤');
  }

  /**
   * 소리가 다시 남. 오래(6초 이상) 끊겼으면 영상을 멈췄다가 이어 튼 것으로,
   * 짧으면 영상 안의 조용한 대목으로 보고 바로 다시 말한다. 어느 쪽이든 다음 대조로 확인한다.
   */
  sound(wall) {
    if (this.pausedAt == null) return;
    const gap = wall - this.pausedAt;
    const paused = gap >= 6;
    if (paused) this.delta += gap;
    this.good = [];
    this.pausedAt = null;
    this.tentative = true;
    this.lastGood = wall;
    this.state = 'locked';
    this._note(wall, paused ? `소리 돌아옴 — ${gap.toFixed(1)}초 멈췄다 이어 튼 것으로` : '소리 돌아옴 — 계속 흐른 것으로');
  }

  /** 말은 꽤 들렸는데(낱말 8개 이상) 지금 위치 근처와 안 맞았다. 세 번 이어지면 다른 데를 보고 있는 것 — 말을 멈춘다. */
  miss(wall, nWords) {
    if (this.state !== 'locked' || nWords < 8) return;
    if (++this.misses >= 3) {
      this.state = 'hold';
      this.misses = 0;
      this._note(wall, '안 맞음 — 말 멈추고 다시 찾는 중');
    }
  }

  /** 주기적으로 부른다. 오래 못 맞추면 말을 멈춘다. */
  tick(wall) {
    if (this.state === 'locked' && this.lastGood != null && wall - this.lastGood > LOST_AFTER) {
      this.state = 'hold';
      this._note(wall, '놓침 — 다시 찾는 중');
    }
  }
}
