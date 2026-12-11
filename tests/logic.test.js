import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseValue, judgePair, buildCsv, csvFileName, pairKey, twoPointDistance, DEFAULT_RADIUS,
} from '../js/logic.js';

// 1チーム分: 2投 [CW, CCW]、値は中心からの距離 cm（1点計測）
const mk = (color, values, extra = {}) => ({
  id: `${color}-${values.join('-')}`, datetime: '2026-12-10T10:15', round: 'Round 1', sheet: 'A', color,
  throws: values.map((value, i) => ({ turn: i === 0 ? 'CW' : 'CCW', method: 'direct', value })),
  ...extra,
});

test('parseValue', () => {
  assert.equal(parseValue('12.5'), 12.5);
  assert.equal(parseValue('１２，５'), 12.5);
  assert.equal(parseValue('199.6'), 199.6);
  assert.equal(parseValue('199.7'), null);
  assert.equal(parseValue('12.55'), null);
  assert.equal(parseValue('abc'), null);
  assert.equal(parseValue(''), null);
  assert.equal(parseValue('-1'), null);
});

test('2点計測: ピン直上(a=b=r) → 0', () => {
  const r = DEFAULT_RADIUS;
  assert.equal(twoPointDistance(r, r), 0);
});

test('2点計測: 既知の位置から a,b を作って逆算できる（中心側の解）', () => {
  const r = DEFAULT_RADIUS;
  // A=(0,r), B=(r,0)。弦ABの中心側（x+y<r）にある点だけを試す
  const points = [[10, 20], [-15, 5], [0, -30], [20, -10], [-25, -25], [30, 12], [5, 0], [0.5, 0.5]];
  for (const [x, y] of points) {
    const a = Math.round(Math.hypot(x, y - r) * 10) / 10;
    const b = Math.round(Math.hypot(x - r, y) * 10) / 10;
    const expected = Math.hypot(x, y);
    const got = twoPointDistance(a, b, r);
    assert.ok(Math.abs(got - expected) <= 0.3, `(${x},${y}) expected ${expected.toFixed(2)} got ${got}`);
  }
});

test('2点計測: a と b を入れ替えても同じ（中心は対称軸上）', () => {
  assert.equal(twoPointDistance(50, 70), twoPointDistance(70, 50));
});

test('2点計測: 半径に応じて変わる / 不整合な値は null', () => {
  assert.notEqual(twoPointDistance(50, 70, 60.96), twoPointDistance(50, 70, 70));
  assert.equal(twoPointDistance(1, 1), null); // 2点間(約86cm)より近い両点はあり得ない
  assert.equal(twoPointDistance(10, 100), null); // |a-b| > AB
  assert.equal(twoPointDistance(NaN, 5), null);
  assert.equal(twoPointDistance(5, 5, 0), null);
});

test('2投の合計が小さい方が後攻', () => {
  const j = judgePair(mk('Red', [10, 20]), mk('Yellow', [5, 30]));
  assert.equal(j.status, 'decided');
  assert.equal(j.hammer, 'Red'); // 30.0 < 35.0
  assert.equal(j.first, 'Yellow');
  assert.equal(j.reason, 'score');
});

test('合計同値は良い方の投球（最小値）で判定', () => {
  const j = judgePair(mk('Red', [10, 30]), mk('Yellow', [20, 20]));
  assert.equal(j.reason, 'min');
  assert.equal(j.hammer, 'Red');
});

test('小数の合計も誤差なく比較 (0.1+0.2 vs 0.3)', () => {
  const j = judgePair(mk('Red', [0.1, 0.2]), mk('Yellow', [0.3, 0]));
  assert.equal(j.reason, 'min'); // 合計は同値、最小値 0.1 vs 0.0
  assert.equal(j.hammer, 'Yellow');
});

test('完全同点 / 両チーム 199.6×2 も同点', () => {
  assert.equal(judgePair(mk('Red', [10, 20]), mk('Yellow', [20, 10])).status, 'tie');
  assert.equal(judgePair(mk('Red', [199.6, 199.6]), mk('Yellow', [199.6, 199.6])).status, 'tie');
});

test('同点: 手動指定 / 追加計測', () => {
  const r = mk('Red', [10, 20]);
  const y = mk('Yellow', [20, 10]);
  assert.equal(judgePair(r, y, { override: 'Yellow' }).hammer, 'Yellow');
  const tb = judgePair(r, y, { tiebreak: { Red: 5, Yellow: 8 } });
  assert.equal(tb.hammer, 'Red');
  assert.equal(tb.reason, 'tiebreak');
  assert.equal(judgePair(r, y, { tiebreak: { Red: 5, Yellow: 5 } }).status, 'tie');
  // 同点でなければ手動指定は無視される
  assert.equal(judgePair(mk('Red', [1, 1]), mk('Yellow', [9, 9]), { override: 'Yellow' }).hammer, 'Red');
});

test('未入力', () => {
  const j = judgePair(mk('Red', [10, 20]), undefined);
  assert.equal(j.status, 'pending');
  assert.deepEqual(j.missing, ['Yellow']);
});

test('1点計測と2点計測の混在でも比較できる', () => {
  const red = mk('Red', [10, 20]);
  red.throws[1] = { turn: 'CCW', method: 'two', a: 50, b: 70, value: twoPointDistance(50, 70) };
  const yellow = mk('Yellow', [15, 15]);
  const j = judgePair(red, yellow);
  assert.equal(j.status, 'decided');
});

test('CSV: ヘッダーと行（1点計測・2点計測の混在）', () => {
  const red = mk('Red', [14.2, 28.5]);
  red.throws[1] = { turn: 'CCW', method: 'two', a: 50.0, b: 70.0, value: 28.5 };
  const yellow = mk('Yellow', [20, 30.5]);
  const csv = buildCsv([yellow, red], {}, 'Round 1', ['A']);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines[0], [
    '日時', 'ラウンド', 'シート', 'ストーンカラー',
    '1投目_ターン', '1投目_計測方式', '1投目_点A距離(cm)', '1投目_点B距離(cm)', '1投目_中心距離(cm)',
    '2投目_ターン', '2投目_計測方式', '2投目_点A距離(cm)', '2投目_点B距離(cm)', '2投目_中心距離(cm)',
    '合計値(cm)', '判定結果',
  ].join(','));
  // 赤が先。合計 42.7 < 50.5 → 後攻
  assert.equal(lines[1], '2026-12-10 10:15,Round 1,A,Red,CW,1点計測,,,14.2,CCW,2点計測,50.0,70.0,28.5,42.7,後攻');
  assert.equal(lines[2], '2026-12-10 10:15,Round 1,A,Yellow,CW,1点計測,,,20.0,CCW,1点計測,,,30.5,50.5,先攻');
  assert.equal(lines.length, 3);
});

test('CSV: 片方のみ入力なら判定は空欄', () => {
  const csv = buildCsv([mk('Red', [10, 20])], {}, 'Round 1', ['A']);
  assert.ok(csv.trimEnd().split('\r\n')[1].endsWith(',30.0,'));
});

test('CSV: 数式インジェクション・引用符のエスケープ', () => {
  const e = mk('Red', [10, 20], { round: '=A1,"x"' });
  const csv = buildCsv([e], {}, '=A1,"x"', ['A']);
  assert.ok(csv.includes('"\'=A1,""x"""'));
});

test('ファイル名', () => {
  assert.equal(csvFileName('Round 1', new Date(2026, 11, 10, 10, 30)), 'DSC_Round1_20261210_1030.csv');
  assert.equal(csvFileName('a/b', new Date(2026, 0, 2, 3, 4)), 'DSC_a_b_20260102_0304.csv');
});

test('pairKey', () => {
  assert.notEqual(pairKey('a', 'bc'), pairKey('ab', 'c'));
});
