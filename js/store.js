// LocalStorage への永続化
// v2: 1エントリ=[1投目(CW), 2投目(CCW)]。投ごとに計測方式(direct/two)。片方が null の一時保存を許す。
// v1 のデータは形式が異なるため読み込まない。
import {
  DEFAULT_RADIUS, DEFAULT_MAX_ROUNDS, MAX_ROUNDS_LIMIT, DEFAULT_OFFSET, OFFSET_LIMIT,
} from './logic.js';

const KEY = 'dsc_checker_v2';

const defaults = () => ({
  entries: [],
  pairs: {}, // { [pairKey]: { override?, tiebreak? } }
  settings: {
    sheets: ['A', 'B', 'C', 'D', 'E', 'F'], clientId: '', radius: DEFAULT_RADIUS,
    tournamentName: '', maxRounds: DEFAULT_MAX_ROUNDS,
    showTeamName: true, offset: DEFAULT_OFFSET,
  },
  ui: { round: '', sheet: 'A', viewRound: '', phase: '1' },
});

export function load() {
  const base = defaults();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const d = JSON.parse(raw);
    const settings = { ...base.settings, ...(d.settings || {}) };
    if (!Array.isArray(settings.sheets) || !settings.sheets.length) settings.sheets = base.settings.sheets;
    if (!(settings.radius > 0)) settings.radius = DEFAULT_RADIUS;
    if (typeof settings.tournamentName !== 'string') settings.tournamentName = '';
    if (typeof settings.showTeamName !== 'boolean') settings.showTeamName = true;
    if (!Number.isFinite(settings.offset) || settings.offset < 0 || settings.offset > OFFSET_LIMIT) {
      settings.offset = DEFAULT_OFFSET;
    }
    if (!Number.isInteger(settings.maxRounds) || settings.maxRounds < 1 || settings.maxRounds > MAX_ROUNDS_LIMIT) {
      settings.maxRounds = DEFAULT_MAX_ROUNDS;
    }
    return {
      entries: Array.isArray(d.entries) ? d.entries.filter(validEntry) : [],
      pairs: d.pairs && typeof d.pairs === 'object' ? d.pairs : {},
      settings,
      ui: validUi({ ...base.ui, ...(d.ui || {}) }),
    };
  } catch {
    return base;
  }
}

/** 保存に失敗（容量超過・プライベートモード等）した場合は false。 */
export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function validUi(ui) {
  if (!['1', '2', 'both'].includes(ui.phase)) ui.phase = '1';
  return ui;
}

function validThrow(t) {
  return t && (t.turn === 'CW' || t.turn === 'CCW') && typeof t.value === 'number'
    && (t.method === 'direct' || (t.method === 'two' && typeof t.a === 'number' && typeof t.b === 'number'));
}

function validEntry(e) {
  // throws は [1投目, 2投目]。一時保存のため片方は null でもよい（両方 null は不可）
  return e && typeof e.id === 'string' && typeof e.round === 'string' && typeof e.sheet === 'string'
    && (e.color === 'Red' || e.color === 'Yellow')
    && Array.isArray(e.throws) && e.throws.length === 2
    && e.throws.every((t) => t === null || validThrow(t)) && e.throws.some(Boolean)
    && typeof e.datetime === 'string';
}
