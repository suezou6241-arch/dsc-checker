// 判定ロジック・CSV生成（DOM非依存の純粋関数）
//
// DSC のルール:
//  - 各チームが時計回り(CW)・反時計回り(CCW)を1投ずつ投げ、中心(ピン)からの距離の合計で判定する。
//  - 距離の測り方は1投ごとに「1点計測」か「2点計測」。
//    2点計測は、ピンに近く直接測れない場合に、4フィート円上の2点（A: センターライン上 /
//    B: Aから右回りに90°の円周上）からストーンまでの距離 a, b を測り、中心からの距離を算出する。
//
// 距離の比較は浮動小数点誤差を避けるため、0.1cm 単位の整数（tenths）で行う。

export const COLORS = ['Red', 'Yellow'];
export const NO_TOUCH = 199.6;
export const COLOR_LABEL = { Red: '赤', Yellow: '黄' };
/** 4フィート円（直径 121.92cm）の半径 cm */
export const DEFAULT_RADIUS = 60.96;

/** 各投の実測値に加算する値（cm）の既定値と上限 */
export const DEFAULT_OFFSET = 14.2;
export const OFFSET_LIMIT = 50;

/** ラウンド数（管理タブで指定）の既定値と上限 */
export const DEFAULT_MAX_ROUNDS = 10;
export const MAX_ROUNDS_LIMIT = 50;
/** ラウンド選択肢の名称（例: Round 1） */
export const roundLabel = (n) => `Round ${n}`;

export const CSV_HEADER = [
  '日時', 'ラウンド', 'シート', 'ストーンカラー',
  '1投目_ターン', '1投目_計測方式', '1投目_点A距離(cm)', '1投目_点B距離(cm)', '1投目_中心距離(cm)',
  '2投目_ターン', '2投目_計測方式', '2投目_点A距離(cm)', '2投目_点B距離(cm)', '2投目_中心距離(cm)',
  '合計値(cm)', '判定結果',
];

/** 入力文字列を cm 値（小数1桁, 0〜199.6）に変換。不正なら null。 */
export function parseValue(input) {
  if (input == null) return null;
  const s = String(input).normalize('NFKC').trim().replace(',', '.');
  if (!/^(\d{1,3}(\.\d?)?|\.\d)$/.test(s)) return null;
  const tenths = Math.round(parseFloat(s) * 10);
  if (tenths < 0 || tenths > Math.round(NO_TOUCH * 10)) return null;
  return tenths / 10;
}

export const toTenths = (cm) => Math.round(Number(cm) * 10);
export const fmt = (tenths) => (tenths / 10).toFixed(1);
export const pairKey = (round, sheet) => `${round}\u0000${sheet}`;

/**
 * 2点計測: 点Aまでの距離 a、点Bまでの距離 b から、中心（ピン）までの距離 cm を求める。
 *
 * 座標: 中心を原点、A=(0, r)（センターライン上）、B=(r, 0)（Aから右回り90°）。
 * a, b から2円の交点を求めると、弦ABの両側に2つの解がある。ピンに近い位置の計測用なので、
 * 中心と同じ側の解を採用する。値が三角不等式を満たさない場合は null。
 * 結果は 0.1cm に丸める。
 */
export function twoPointDistance(a, b, r = DEFAULT_RADIUS) {
  if (![a, b, r].every((n) => Number.isFinite(n) && n >= 0) || r === 0) return null;
  const L = r * Math.SQRT2; // 弦 AB の長さ
  const t = (a * a - b * b + L * L) / (2 * L); // A から弦上の足までの距離
  const h2 = a * a - t * t;
  // 測定値は 0.1cm 刻みなので、弦上ちょうどの場合の丸め誤差(〜0.5cm)は許容する
  if (h2 < 0 && Math.abs(t) - a > 0.5) return null;
  const h = Math.sqrt(Math.max(0, h2));
  const k = Math.SQRT1_2;
  const x = t * k - h * k;
  const y = r - t * k - h * k;
  return Math.round(Math.hypot(x, y) * 10) / 10;
}

/** 1投目・2投目が両方入力済みか。throws は [1投目|null, 2投目|null]（片方だけの一時保存を許す）。 */
export const isComplete = (entry) => !!entry && entry.throws.length === 2 && entry.throws.every(Boolean);

/**
 * エントリの集計値（tenths）。offsetCm は各投の実測値に加算する値（cm）。
 * 保存データは実測値のまま持ち、集計時に加算する。
 */
export function summarize(entry, offsetCm = 0) {
  const add = toTenths(offsetCm);
  const tenths = entry.throws.filter(Boolean).map((t) => toTenths(t.value) + add);
  return {
    tenths,
    total: tenths.reduce((a, b) => a + b, 0),
    min: Math.min(...tenths),
  };
}

/**
 * 同一ラウンド・同一シートの赤/黄を判定する。
 * extra: { override?: 'Red'|'Yellow'（手動で後攻を指定）, tiebreak?: { Red?: number, Yellow?: number }（追加計測 cm） }
 *
 * status:
 *  - pending : どちらかが未入力
 *  - decided : 判定済み（hammer / first / reason = score|min|tiebreak|manual）
 *  - tie     : 同点（再計測 / コイントス等が必要）
 */
export function judgePair(red, yellow, extra = {}, offsetCm = 0) {
  const res = {
    status: 'pending', hammer: null, first: null, reason: null,
    missing: [], totals: {},
  };
  if (!isComplete(red)) res.missing.push('Red');
  if (!isComplete(yellow)) res.missing.push('Yellow');
  if (res.missing.length) return res;

  const s = { Red: summarize(red, offsetCm), Yellow: summarize(yellow, offsetCm) };
  res.totals = { Red: s.Red.total, Yellow: s.Yellow.total };

  const decide = (hammer, reason) => {
    res.status = 'decided';
    res.hammer = hammer;
    res.first = hammer === 'Red' ? 'Yellow' : 'Red';
    res.reason = reason;
    return res;
  };
  const smaller = (a, b) => (a < b ? 'Red' : 'Yellow');

  // 1) 2投の合計距離。小さい方が後攻（Hammer）
  if (s.Red.total !== s.Yellow.total) {
    return decide(smaller(s.Red.total, s.Yellow.total), 'score');
  }
  // 2) 合計が同値: 良い方の投球（最小値）を比較
  if (s.Red.min !== s.Yellow.min) {
    return decide(smaller(s.Red.min, s.Yellow.min), 'min');
  }

  // 3) 完全同点。手動指定 > 追加計測値 の順で解決
  if (extra.override === 'Red' || extra.override === 'Yellow') {
    return decide(extra.override, 'manual');
  }
  const tb = extra.tiebreak || {};
  if (tb.Red != null && tb.Yellow != null) {
    const r = toTenths(tb.Red);
    const y = toTenths(tb.Yellow);
    if (r !== y) return decide(smaller(r, y), 'tiebreak');
  }
  res.status = 'tie';
  return res;
}

export function sheetOrderIndex(sheets, sheet) {
  const i = sheets.indexOf(sheet);
  return i === -1 ? sheets.length : i;
}

/** 判定結果の CSV 表記（後攻 / 先攻 / 同点 / 空欄）。 */
export function resultLabel(judge, color) {
  if (judge.status === 'decided') return judge.hammer === color ? '後攻' : '先攻';
  if (judge.status === 'tie') return '同点';
  return '';
}

function csvCell(value, { text = true } = {}) {
  let s = value == null ? '' : String(value);
  // CSVインジェクション対策（Excelで数式として解釈される先頭文字）
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function throwCells(t) {
  if (!t) return ['', '', '', '', ''];
  const two = t.method === 'two';
  return [
    csvCell(t.turn),
    csvCell(two ? '2点計測' : '1点計測'),
    csvCell(two ? t.a.toFixed(1) : '', { text: false }),
    csvCell(two ? t.b.toFixed(1) : '', { text: false }),
    csvCell(t.value.toFixed(1), { text: false }),
  ];
}

/**
 * 指定ラウンドのCSV本文を生成（BOMなし・CRLF）。
 * pairs: { [pairKey]: extra }
 */
export function buildCsv(entries, pairs, round, sheets = [], offsetCm = 0) {
  const target = entries.filter((e) => e.round === round);
  target.sort((a, b) =>
    sheetOrderIndex(sheets, a.sheet) - sheetOrderIndex(sheets, b.sheet)
    || a.sheet.localeCompare(b.sheet)
    || COLORS.indexOf(a.color) - COLORS.indexOf(b.color));

  const rows = [CSV_HEADER.map((c) => csvCell(c, { text: false })).join(',')];
  for (const e of target) {
    const red = target.find((x) => x.sheet === e.sheet && x.color === 'Red');
    const yellow = target.find((x) => x.sheet === e.sheet && x.color === 'Yellow');
    const judge = judgePair(red, yellow, pairs[pairKey(e.round, e.sheet)] || {}, offsetCm);
    rows.push([
      csvCell(e.datetime.replace('T', ' ')),
      csvCell(e.round),
      csvCell(e.sheet),
      csvCell(e.color),
      ...throwCells(e.throws[0]),
      ...throwCells(e.throws[1]),
      csvCell(isComplete(e) ? fmt(summarize(e, offsetCm).total) : '', { text: false }),
      csvCell(resultLabel(judge, e.color)),
    ].join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

/** DSC_{ラウンド名}_{YYYYMMDD_HHmm}.csv */
export function csvFileName(round, date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}_${p(date.getHours())}${p(date.getMinutes())}`;
  const safe = String(round).normalize('NFKC').replace(/\s+/g, '').replace(/[\\/:*?"<>|]/g, '_') || 'Round';
  return `DSC_${safe}_${stamp}.csv`;
}
