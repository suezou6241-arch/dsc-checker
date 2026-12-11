import {
  COLORS, COLOR_LABEL, NO_TOUCH, parseValue, fmt, pairKey, summarize, judgePair,
  twoPointDistance, sheetOrderIndex, buildCsv, csvFileName,
  MAX_ROUNDS_LIMIT, roundLabel, OFFSET_LIMIT, isComplete,
} from './logic.js';
import * as store from './store.js';
import { uploadToDrive } from './drive.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const THROWS = [1, 2];

let state = store.load();

// 入力フォームの一時状態
const form = {
  editingId: null,
  datetime: nowLocal(),
  round: state.ui.round || roundLabel(1),
  sheet: state.ui.sheet || state.settings.sheets[0] || 'A',
  color: 'Red',
  phase: state.ui.phase || '1', // 入力する投: '1' | '2' | 'both'
  team: '',
  method1: 'direct', method2: 'direct',
  v1: '', v2: '', // 1点計測: 中心からの距離
  a1: '', a2: '', // 2点計測: 点Aからの距離
  b1: '', b2: '', // 2点計測: 点Bからの距離
};

/* ---------- ユーティリティ ---------- */
function nowLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

let toastTimer = null;
function toast(message, link) {
  const el = $('#toast');
  el.replaceChildren(message);
  if (link) el.append(h('a', { href: link.href, target: '_blank', rel: 'noopener noreferrer' }, link.label));
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, link ? 12000 : 4000);
}

function persist() {
  if (!store.save(state)) toast('⚠ 端末への保存に失敗しました（容量不足/プライベートモード）');
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const findEntry = (round, sheet, color) =>
  state.entries.find((e) => e.round === round && e.sheet === sheet && e.color === color);
const getJudge = (round, sheet) =>
  judgePair(findEntry(round, sheet, 'Red'), findEntry(round, sheet, 'Yellow'), state.pairs[pairKey(round, sheet)] || {}, state.settings.offset);

function rounds() {
  const latest = new Map();
  for (const e of state.entries) {
    if (!latest.has(e.round) || latest.get(e.round) < e.datetime) latest.set(e.round, e.datetime);
  }
  return [...latest.entries()].sort((a, b) => (a[1] < b[1] ? 1 : -1)).map(([r]) => r);
}

function sheetsFor(round) {
  const set = new Set(state.settings.sheets);
  state.entries.filter((e) => e.round === round).forEach((e) => set.add(e.sheet));
  return [...set].sort((a, b) => sheetOrderIndex(state.settings.sheets, a) - sheetOrderIndex(state.settings.sheets, b));
}

// DSC のターンは固定: 1投目 = 時計回り(CW)、2投目 = 反時計回り(CCW)
const TURNS = { 1: 'CW', 2: 'CCW' };

/* ---------- 判定カード ---------- */
function throwLines(e) {
  const add = state.settings.offset;
  return e.throws.map((t, i) => {
    if (!t) return `${i + 1}投目 未入力`;
    const two = t.method === 'two' ? `（2点 A ${t.a.toFixed(1)} / B ${t.b.toFixed(1)}）` : '';
    // 実測値 → 加算後の値
    const adjusted = add ? ` → ${(t.value + add).toFixed(1)}` : '';
    return `${i + 1}投目 ${t.turn} ${t.value.toFixed(1)}${adjusted}${two}`;
  }).join(' / ');
}

function teamRow(round, sheet, color, judge, { allowActions }) {
  const entry = findEntry(round, sheet, color);
  const label = entry?.team || COLOR_LABEL[color];
  const row = h('div', { class: 'team-row' },
    h('span', { class: `dot dot-${color.toLowerCase()}`, 'aria-hidden': 'true' }),
    h('span', { class: 'team-name' }, `${label}${entry?.team ? `（${COLOR_LABEL[color]}）` : ''}`),
    h('span', { class: 'team-total' }, !entry ? h('small', {}, '未入力')
      : isComplete(entry) ? [fmt(summarize(entry, state.settings.offset).total), h('small', {}, ' cm')]
        : h('small', {}, `${entry.throws[0] ? 1 : 2}投目のみ`)));

  if (entry) row.append(h('span', { class: 'team-detail' }, throwLines(entry)));

  const badge = judgeBadge(judge, color);
  if (badge || allowActions) {
    const actions = h('div', { class: 'team-actions' }, badge);
    if (allowActions) {
      if (entry) {
        if (!isComplete(entry)) {
          const next = entry.throws[0] ? '2' : '1';
          actions.append(h('button', { type: 'button', class: 'btn-small', onclick: () => startNew(round, sheet, color, next) }, `${next}投目を入力`));
        }
        actions.append(
          h('button', { type: 'button', class: 'btn-small', onclick: () => startEdit(entry.id) }, '編集'),
          h('button', { type: 'button', class: 'btn-small', onclick: () => deleteEntry(entry.id) }, '削除'));
      } else {
        actions.append(h('button', { type: 'button', class: 'btn-small', onclick: () => startNew(round, sheet, color) }, '入力する'));
      }
    }
    row.append(actions);
  }
  return row;
}

function judgeBadge(judge, color) {
  if (judge.status === 'decided') {
    return judge.hammer === color
      ? h('span', { class: 'badge badge-hammer' }, '🔨 後攻 (Hammer)')
      : h('span', { class: 'badge badge-first' }, '先攻');
  }
  if (judge.status === 'tie') return h('span', { class: 'badge badge-tie' }, '同点');
  return null;
}

function tiePanel(round, sheet, judge) {
  const extra = state.pairs[pairKey(round, sheet)] || {};
  const panel = h('div', { class: 'tie-panel' });

  if (judge.status === 'tie') {
    panel.append(h('strong', {}, '同点（合計・良い方の投球とも同値）。追加計測またはコイントス等で決めてください'));
    const inputs = {};
    const row = h('div', { class: 'inline-form' });
    for (const c of COLORS) {
      inputs[c] = h('input', {
        type: 'text', inputmode: 'decimal', autocomplete: 'off',
        placeholder: `${COLOR_LABEL[c]} 追加cm`, 'aria-label': `${COLOR_LABEL[c]}の追加計測値`,
        value: extra.tiebreak?.[c] != null ? String(extra.tiebreak[c]) : '',
      });
      row.append(inputs[c]);
    }
    panel.append(row, h('button', {
      type: 'button', class: 'secondary wide',
      onclick: () => {
        const r = parseValue(inputs.Red.value);
        const y = parseValue(inputs.Yellow.value);
        if (r == null || y == null) return toast('追加計測値は 0〜199.6 の数値で両方入力してください');
        if (r === y) return toast('追加計測値も同値です。別の値か手動指定を使ってください');
        updatePair(round, sheet, { tiebreak: { Red: r, Yellow: y }, override: undefined });
      },
    }, '追加計測で判定'));
    panel.append(h('p', { class: 'note' }, '手動で後攻を指定:'),
      h('div', { class: 'inline-form' }, COLORS.map((c) => h('button', {
        type: 'button', class: 'secondary', style: 'flex:1',
        onclick: () => updatePair(round, sheet, { override: c, tiebreak: undefined }),
      }, `${COLOR_LABEL[c]}を後攻に`))));
    return panel;
  }

  if (judge.status === 'decided' && (judge.reason === 'manual' || judge.reason === 'tiebreak')) {
    const text = judge.reason === 'manual'
      ? '同点のため手動で指定'
      : `同点のため追加計測で判定（赤 ${extra.tiebreak.Red.toFixed(1)} / 黄 ${extra.tiebreak.Yellow.toFixed(1)} cm）`;
    panel.append(h('p', { class: 'note' }, text),
      h('button', { type: 'button', class: 'btn-small', onclick: () => updatePair(round, sheet, { override: undefined, tiebreak: undefined }) }, '判定をやり直す'));
    return panel;
  }
  return null;
}

function sheetCard(round, sheet, { allowActions = true } = {}) {
  const judge = getJudge(round, sheet);
  const stateText = {
    pending: `${judge.missing.map((c) => COLOR_LABEL[c]).join('・')}の入力待ち`,
    decided: '判定済み',
    tie: '⚠ 同点',
  }[judge.status];

  const card = h('article', { class: `card status-${judge.status}` },
    h('header', { class: 'card-head' }, h('h3', {}, `シート ${sheet}`), h('span', { class: 'state' }, stateText)),
    COLORS.map((c) => teamRow(round, sheet, c, judge, { allowActions })));
  if (judge.status === 'decided' && judge.reason === 'min') {
    card.append(h('p', { class: 'note' }, '合計が同値のため、良い方の投球（最小値）で判定'));
  }
  const tp = tiePanel(round, sheet, judge);
  if (tp) card.append(tp);
  return card;
}

function updatePair(round, sheet, patch) {
  const key = pairKey(round, sheet);
  const next = { ...(state.pairs[key] || {}), ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  if (Object.keys(next).length) state.pairs[key] = next; else delete state.pairs[key];
  persist();
  renderAll();
}

/* ---------- 描画 ---------- */
function renderAll() {
  renderForm();
  renderLive();
  renderResults();
  renderAdmin();
}

function renderLive() {
  const box = $('#liveResult');
  box.replaceChildren();
  const round = form.round.trim();
  if (round && state.entries.some((e) => e.round === round && e.sheet === form.sheet)) {
    box.append(sheetCard(round, form.sheet));
  }
}

/** ラウンド選択肢: Round 1〜最大。最大より先のデータや旧形式のラウンド名も選択中なら残す。 */
function roundOptions() {
  const list = Array.from({ length: state.settings.maxRounds }, (_, i) => roundLabel(i + 1));
  if (form.round && !list.includes(form.round)) list.push(form.round);
  return list;
}

function renderTitle() {
  const el = $('#tournamentTitle');
  const name = (state.settings.tournamentName || '').trim();
  el.textContent = name;
  el.hidden = !name;
}

function renderForm() {
  renderTitle();
  $('#round').replaceChildren(...roundOptions().map((r) => h('option', { value: r, selected: r === form.round }, r)));
  $('#team').value = form.team;
  $('#team').hidden = !state.settings.showTeamName;
  for (const i of THROWS) {
    for (const k of ['v', 'a', 'b']) $(`#${k}${i}`).value = form[`${k}${i}`];
  }
  $('#editBanner').hidden = !form.editingId;

  // シートボタン（設定に無いシートで編集中の場合も表示）
  const sheets = sheetsFor(form.round.trim());
  if (!sheets.includes(form.sheet)) sheets.push(form.sheet);
  $('#sheetButtons').replaceChildren(...sheets.map((s) => h('button', { type: 'button', 'data-value': s }, s)));

  syncPressed();
}

/** 2点計測の中心距離を、現在の入力値と設定半径から求める。 */
function computeTwoPoint(i) {
  const a = parseValue(form[`a${i}`]);
  const b = parseValue(form[`b${i}`]);
  if (a == null || b == null) return { empty: !form[`a${i}`].trim() && !form[`b${i}`].trim(), value: null };
  return { empty: false, value: twoPointDistance(a, b, state.settings.radius), a, b };
}

function updateCalc(i) {
  const el = $(`#calc${i}`);
  el.className = 'calc';
  if (form[`method${i}`] !== 'two') { el.textContent = ''; return; }
  const r = computeTwoPoint(i);
  if (r.empty) { el.textContent = ''; return; }
  if (r.value == null) {
    el.classList.add('bad');
    el.textContent = '計算できません。A・B の距離を確認してください';
    return;
  }
  el.textContent = `中心まで ${r.value.toFixed(1)} cm`;
}

function syncPressed() {
  $$('.seg[data-field]').forEach((seg) => {
    const current = String(form[seg.dataset.field]);
    $$('button', seg).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === current)));
  });
  $('#throw1').hidden = form.phase === '2';
  $('#throw2').hidden = form.phase === '1';
  $('#saveBtn').textContent = `${form.editingId ? '更新して' : ''}${form.phase === 'both' ? '確定' : `${form.phase}投目を保存`}`;
  for (const i of THROWS) {
    const two = form[`method${i}`] === 'two';
    $(`#direct${i}`).hidden = two;
    $(`#two${i}`).hidden = !two;
    updateCalc(i);
  }
}

function renderResults() {
  const list = rounds();
  const sel = $('#viewRound');
  if (!list.includes(state.ui.viewRound)) state.ui.viewRound = list.includes(form.round.trim()) ? form.round.trim() : (list[0] || '');
  sel.replaceChildren(...(list.length ? list : ['']).map((r) =>
    h('option', { value: r, selected: r === state.ui.viewRound }, r || '（データなし）')));

  const round = state.ui.viewRound;
  const cards = $('#cards');
  cards.replaceChildren();
  if (!round) {
    $('#summaryLine').textContent = 'まだデータがありません。「入力」タブから登録してください。';
    return;
  }
  const sheets = sheetsFor(round);
  const judges = sheets.map((s) => getJudge(round, s));
  const decided = judges.filter((j) => j.status === 'decided').length;
  const ties = judges.filter((j) => j.status === 'tie').length;
  $('#summaryLine').textContent = `判定済み ${decided} / ${sheets.length} シート${ties ? `（同点 ${ties}）` : ''}`;
  sheets.forEach((s) => cards.append(sheetCard(round, s)));
}

function renderAdmin() {
  $('#sheetConfig').replaceChildren(...state.settings.sheets.map((s) =>
    h('button', {
      type: 'button', 'aria-pressed': 'true', title: 'タップで削除',
      onclick: () => removeSheet(s),
    }, `${s} ✕`)));
  $('#clientId').value = state.settings.clientId || '';
  $('#radius').value = String(state.settings.radius);
  $('#tournamentName').value = state.settings.tournamentName || '';
  $('#maxRounds').value = String(state.settings.maxRounds);
  $('#offset').value = String(state.settings.offset);
  $$('#teamNameSeg button').forEach((b) =>
    b.setAttribute('aria-pressed', String((b.dataset.value === 'on') === state.settings.showTeamName)));
  const list = rounds();
  $('#deleteRound').replaceChildren(...(list.length ? list : ['']).map((r) => h('option', { value: r }, r || '（データなし）')));
}

/* ---------- 入力フォーム ---------- */
function showError(msg) {
  const el = $('#formError');
  el.textContent = msg || '';
  el.hidden = !msg;
}

function resetValues() {
  form.team = '';
  for (const i of THROWS) {
    form[`method${i}`] = 'direct';
    form[`v${i}`] = ''; form[`a${i}`] = ''; form[`b${i}`] = '';
  }
}

function startNew(round, sheet, color, phase) {
  form.editingId = null;
  form.round = round; form.sheet = sheet; form.color = color;
  if (phase) { form.phase = phase; state.ui.phase = phase; persist(); }
  form.datetime = nowLocal();
  resetValues();
  showError('');
  showTab('input');
  renderAll();
  $('#throw1').scrollIntoView({ block: 'center' });
}

function startEdit(id) {
  const e = state.entries.find((x) => x.id === id);
  if (!e) return;
  resetValues();
  Object.assign(form, {
    editingId: e.id, datetime: e.datetime, round: e.round, sheet: e.sheet, color: e.color, team: e.team || '',
    // 片方だけの一時保存なら、未入力の投目を入力する状態で開く
    phase: isComplete(e) ? 'both' : (e.throws[0] ? '2' : '1'),
  });
  e.throws.forEach((t, idx) => {
    if (!t) return;
    const i = idx + 1;
    form[`method${i}`] = t.method;
    form[`v${i}`] = t.method === 'direct' ? String(t.value) : '';
    form[`a${i}`] = t.method === 'two' ? String(t.a) : '';
    form[`b${i}`] = t.method === 'two' ? String(t.b) : '';
  });
  showError('');
  showTab('input');
  renderAll();
  window.scrollTo({ top: 0 });
}

function cancelEdit() {
  form.editingId = null;
  resetValues();
  showError('');
  renderAll();
}

function deleteEntry(id) {
  const e = state.entries.find((x) => x.id === id);
  if (!e || !confirm(`シート${e.sheet} ${COLOR_LABEL[e.color]}のデータを削除しますか？`)) return;
  state.entries = state.entries.filter((x) => x.id !== id);
  delete state.pairs[pairKey(e.round, e.sheet)];
  if (form.editingId === id) { form.editingId = null; resetValues(); }
  persist();
  renderAll();
}

/** フォームの1投分を検証して { throw } か { error } を返す。 */
function readThrow(i) {
  const label = `${i}投目の`;
  const turn = TURNS[i];

  if (form[`method${i}`] === 'two') {
    const a = parseValue(form[`a${i}`]);
    const b = parseValue(form[`b${i}`]);
    if (a == null || b == null) return { error: `${label}点A・点Bの距離を 0〜${NO_TOUCH} の数値で入力してください` };
    const value = twoPointDistance(a, b, state.settings.radius);
    if (value == null) return { error: `${label}点A・点Bの距離から中心までの距離を計算できません。入力値を確認してください` };
    return { throw: { turn, method: 'two', a, b, value } };
  }
  const value = parseValue(form[`v${i}`]);
  if (value == null) return { error: `${label}中心からの距離は 0〜${NO_TOUCH} の数値（小数第1位まで）で入力してください` };
  return { throw: { turn, method: 'direct', value } };
}

function submitForm(ev) {
  ev.preventDefault();
  const round = form.round.trim();
  if (!round) return showError('ラウンドを選択してください');
  if (!form.sheet) return showError('シートを選択してください');

  // 入力する投（1投目のみ / 2投目のみ / 両方）だけを検証して保存する
  const phase = form.phase;
  const targets = phase === 'both' ? THROWS : [Number(phase)];
  const fresh = {};
  for (const i of targets) {
    const r = readThrow(i);
    if (r.error) return showError(r.error);
    fresh[i] = r.throw;
  }

  const old = state.entries.find((e) => e.id === form.editingId);
  const dup = state.entries.find((e) => e.id !== old?.id && e.round === round && e.sheet === form.sheet && e.color === form.color);

  // 同じシート・色が入力済みなら、未入力の投目を追加する（同じ投目を上書きする場合のみ確認）
  const base = old || dup;
  const overwrite = dup && targets.some((i) => dup.throws[i - 1]);
  if (dup && (old || overwrite)) {
    const what = old ? '入力済みです' : `${targets.filter((i) => dup.throws[i - 1]).join('・')}投目は入力済みです`;
    if (!confirm(`シート${form.sheet}の${COLOR_LABEL[form.color]}は${what}。上書きしますか？`)) return;
  }

  const throws = base ? [...base.throws] : [null, null];
  for (const i of targets) throws[i - 1] = fresh[i];

  const entry = {
    id: base?.id || uid(),
    // 日時は画面に出さず、新規は確定時刻、既存データへの追加・編集は元の日時を保持する
    datetime: base?.datetime || nowLocal(), round, sheet: form.sheet, color: form.color,
    team: old ? form.team.trim() : (form.team.trim() || base?.team || ''), throws,
  };

  state.entries = state.entries.filter((e) => e.id !== entry.id && e.id !== dup?.id);
  state.entries.push(entry);
  // 手動指定・追加計測は、データが変わったらクリア
  delete state.pairs[pairKey(round, entry.sheet)];
  if (old) delete state.pairs[pairKey(old.round, old.sheet)];

  // 次の入力へ: 同じ投目が未入力の次のシート・色を選択（1投目→全シート、2投目→全シートの順で進める）
  form.editingId = null;
  form.datetime = nowLocal();
  resetValues();
  const advanced = advanceTarget(round, entry, phase);
  state.ui = { ...state.ui, round, sheet: form.sheet, viewRound: round, phase: form.phase };
  persist();
  showError('');
  renderAll();
  const label = phase === 'both' ? '' : `${phase}投目を`;
  toast(`${label}保存しました${advanced ? '' : '（すべて入力済みです）'}`);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * 保存した次に入力する枠（色・シート・投目）を選ぶ。
 * 1投目/2投目の入力では、色ごとに「1投目 A→最後のシート、2投目 最後のシート→A」の順（例: 赤ABCDEEDCBA、黄ABCDEEDCBA）。
 * 現在位置から順に進み、未入力の最初の枠へ移る。投目が変わるときは「入力する投」も切り替える。
 * 1・2投目まとめて入力する場合は、シート順→色順。
 */
function advanceTarget(round, entry, phase) {
  const sheets = sheetsFor(round);
  const slot = (sheet, color, ph) => ({ sheet, color, phase: ph, idxs: ph === 'both' ? [1, 2] : [Number(ph)] });
  const slots = phase === 'both'
    ? sheets.flatMap((s) => COLORS.map((c) => slot(s, c, 'both')))
    : COLORS.flatMap((c) => [
      ...sheets.map((s) => slot(s, c, '1')),
      ...[...sheets].reverse().map((s) => slot(s, c, '2')),
    ]);
  const lacks = (x) => {
    const e = findEntry(round, x.sheet, x.color);
    return !e || x.idxs.some((i) => !e.throws[i - 1]);
  };
  const at = slots.findIndex((x) => x.sheet === entry.sheet && x.color === entry.color && x.phase === phase);
  for (let k = 1; k <= slots.length; k++) {
    const next = slots[(at + k) % slots.length];
    if (lacks(next)) {
      form.sheet = next.sheet;
      form.color = next.color;
      form.phase = next.phase;
      return true;
    }
  }
  return false;
}

/* ---------- 管理 ---------- */
function removeSheet(s) {
  if (state.settings.sheets.length <= 1) return toast('シートは最低1つ必要です');
  state.settings.sheets = state.settings.sheets.filter((x) => x !== s);
  if (form.sheet === s && !state.entries.some((e) => e.sheet === s)) form.sheet = state.settings.sheets[0];
  persist();
  renderAll();
}

function addSheet() {
  const input = $('#newSheet');
  const name = input.value.normalize('NFKC').trim().toUpperCase();
  if (!name) return;
  if (state.settings.sheets.includes(name)) return toast('既に登録されています');
  state.settings.sheets.push(name);
  input.value = '';
  persist();
  renderAll();
}

function changeRadius(ev) {
  const raw = ev.target.value.normalize('NFKC').trim().replace(',', '.');
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n < 10 || n > 200) {
    toast('半径は 10〜200 cm の数値で入力してください');
    ev.target.value = String(state.settings.radius);
    return;
  }
  state.settings.radius = n;
  persist();
  syncPressed();
  toast('保存しました（既に入力済みの値は再計算されません）');
}

function changeTournamentName(ev) {
  state.settings.tournamentName = ev.target.value.trim();
  persist();
  renderTitle();
  toast('保存しました');
}

function changeShowTeamName(ev) {
  const btn = ev.target.closest('button');
  if (!btn) return;
  state.settings.showTeamName = btn.dataset.value === 'on';
  persist();
  renderAll();
}

function changeOffset(ev) {
  const n = parseValue(ev.target.value);
  if (n == null || n > OFFSET_LIMIT) {
    toast(`加算値は 0〜${OFFSET_LIMIT} の数値（小数第1位まで）で入力してください`);
    ev.target.value = String(state.settings.offset);
    return;
  }
  state.settings.offset = n;
  persist();
  renderAll();
  toast('保存しました（入力済みの結果も再計算されました）');
}

function changeMaxRounds(ev) {
  const raw = ev.target.value.normalize('NFKC').trim();
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > MAX_ROUNDS_LIMIT) {
    toast(`ラウンド数は 1〜${MAX_ROUNDS_LIMIT} の整数で入力してください`);
    ev.target.value = String(state.settings.maxRounds);
    return;
  }
  state.settings.maxRounds = n;
  persist();
  renderAll();
  toast('保存しました');
}

function deleteRound() {
  const round = $('#deleteRound').value;
  if (!round) return;
  const count = state.entries.filter((e) => e.round === round).length;
  if (!confirm(`ラウンド「${round}」の ${count} 件を削除します。元に戻せません。よろしいですか？`)) return;
  state.entries = state.entries.filter((e) => e.round !== round);
  for (const k of Object.keys(state.pairs)) if (k.startsWith(`${round}\u0000`)) delete state.pairs[k];
  persist();
  renderAll();
  toast('削除しました');
}

function deleteAll() {
  if (!confirm('全ラウンドのデータをすべて削除します。元に戻せません。よろしいですか？')) return;
  if (!confirm('本当に削除しますか？（CSV出力済みか確認してください）')) return;
  state.entries = [];
  state.pairs = {};
  state.ui.viewRound = '';
  form.editingId = null;
  resetValues();
  persist();
  renderAll();
  toast('全データを削除しました');
}

/* ---------- CSV出力 ---------- */
function currentCsv() {
  const round = state.ui.viewRound;
  if (!round || !state.entries.some((e) => e.round === round)) {
    toast('出力するデータがありません');
    return null;
  }
  return {
    round,
    csv: buildCsv(state.entries, state.pairs, round, state.settings.sheets, state.settings.offset),
    fileName: csvFileName(round),
  };
}

function downloadCsv({ csv, fileName }) {
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function exportToDrive() {
  const out = currentCsv();
  if (!out) return;
  const clientId = (state.settings.clientId || GOOGLE_CLIENT_ID || '').trim();
  const fallback = (reason) => {
    if (confirm(`${reason}\nCSVを端末にダウンロードしますか？`)) downloadCsv(out);
  };
  if (!clientId) return fallback('Google の OAuth クライアントIDが未設定です（管理タブで設定できます）。');
  if (!navigator.onLine) return fallback('オフラインのため Google Drive に保存できません。');

  const btn = $('#exportDrive');
  btn.disabled = true;
  btn.textContent = 'アップロード中…';
  try {
    const file = await uploadToDrive({ clientId, fileName: out.fileName, csv: out.csv });
    toast('Google Driveに保存しました', file.webViewLink ? { href: file.webViewLink, label: 'ファイルを開く' } : null);
  } catch (err) {
    fallback(`Google Driveへの保存に失敗しました: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Google DriveへCSV出力';
  }
}

/* ---------- タブ・イベント ---------- */
function showTab(name) {
  $$('.tab').forEach((t) => { t.hidden = t.id !== `tab-${name}`; });
  $$('.tabbar button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  if (name === 'results') renderResults();
  window.scrollTo({ top: 0 });
}

function bind() {
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // セグメント選択（シート/色/計測方法）
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.seg[data-field] button');
    if (!btn || !btn.dataset.value) return;
    const field = btn.closest('.seg').dataset.field;
    form[field] = btn.dataset.value;
    if (field === 'phase') { state.ui.phase = form.phase; persist(); }
    syncPressed();
    if (field === 'sheet') renderLive();
    const method = /^method([12])$/.exec(field);
    if (method) $(`#${form[field] === 'two' ? 'a' : 'v'}${method[1]}`).focus();
  });

  // 199.6 / 0.0 のワンタップ入力
  $$('.quick').forEach((b) => b.addEventListener('click', () => {
    const key = b.dataset.target;
    form[key] = b.dataset.set;
    $(`#${key}`).value = b.dataset.set;
  }));

  $('#round').addEventListener('change', (e) => { form.round = e.target.value; renderAll(); });
  $('#team').addEventListener('input', (e) => { form.team = e.target.value; });
  for (const i of THROWS) {
    for (const k of ['v', 'a', 'b']) {
      $(`#${k}${i}`).addEventListener('input', (e) => { form[`${k}${i}`] = e.target.value; updateCalc(i); });
    }
  }
  $('#entryForm').addEventListener('submit', submitForm);
  $('#cancelEdit').addEventListener('click', cancelEdit);

  $('#viewRound').addEventListener('change', (e) => { state.ui.viewRound = e.target.value; persist(); renderResults(); });
  $('#exportDrive').addEventListener('click', exportToDrive);
  $('#exportLocal').addEventListener('click', () => { const out = currentCsv(); if (out) downloadCsv(out); });

  $('#addSheet').addEventListener('click', addSheet);
  $('#newSheet').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addSheet(); } });
  $('#radius').addEventListener('change', changeRadius);
  $('#tournamentName').addEventListener('change', changeTournamentName);
  $('#maxRounds').addEventListener('change', changeMaxRounds);
  $('#offset').addEventListener('change', changeOffset);
  $('#teamNameSeg').addEventListener('click', changeShowTeamName);
  $('#clientId').addEventListener('change', (e) => { state.settings.clientId = e.target.value.trim(); persist(); toast('保存しました'); });
  $('#deleteRoundBtn').addEventListener('click', deleteRound);
  $('#deleteAllBtn').addEventListener('click', deleteAll);

  const net = () => {
    const el = $('#netStatus');
    el.textContent = navigator.onLine ? 'オンライン' : 'オフライン（端末に保存中）';
    el.classList.toggle('offline', !navigator.onLine);
  };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  net();
}

bind();
renderAll();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* オフライン対応なしで継続 */ });
}
