// Local persistence (localStorage key gtoc.v1). Same shapes as replica/schema.sql.
// The test suite runs the app with ?test=1 so it never touches real data.
import { SUFFIX } from './auth.js';
const KEY = (/[?&]test=1/.test(location.search) ? 'gtoc.test' : 'gtoc.v1') + SUFFIX;
export const STORE_KEY = KEY;
const MAX_DECISIONS = 2000;
const MAX_HAND_LOGS = 300; // replayable hands kept across all sessions

export const EMPTY_PROGRESS = () => ({ xp: 0, days: {}, badges: {}, bestCombo: 0, counts: { decisions: 0, postflop: 0, multiway: 0, ko: 0 } });

const DEFAULT = {
  settings: { units: 'bb', gridMode: 'full', cellNumbers: false, fourColor: true, openStyle: 'standard', baseCharts: SUFFIX ? 'mine' : 'site', theme: 'or', tableSize: 6 },
  sessions: [],
  drills: [],
  progress: EMPTY_PROGRESS(),
  program: { slots: [], categories: [], goals: {} },
};

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT);
    const s = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT), ...s,
      settings: { ...DEFAULT.settings, ...(s.settings || {}) },
      progress: { ...EMPTY_PROGRESS(), ...(s.progress || {}) },
      program: migrateProgram(s.program),
    };
  } catch {
    return structuredClone(DEFAULT);
  }
}

// Programme slots used to be Leakfinder training only, in whole hours.
function migrateProgram(p = {}) {
  const slots = (p.slots || []).map((x) => ({ ...x, minutes: x.minutes ?? (x.hours || 1) * 60, type: x.type || 'train' }));
  return { categories: [], goals: {}, ...p, slots };
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage full or blocked */ }
}

const listeners = new Set();
export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => fn(state));

export const getSettings = () => state.settings;
export function setSetting(k, v) { state.settings[k] = v; save(); emit(); }

export const getSessions = () => state.sessions;
export function saveSession(sess) {
  const i = state.sessions.findIndex((s) => s.id === sess.id);
  if (i >= 0) state.sessions[i] = sess; else state.sessions.unshift(sess);
  // Cap stored decisions and replayable hands across sessions (newest kept).
  let n = 0, logs = 0;
  for (const s of state.sessions) {
    n += s.decisions.length;
    if (n > MAX_DECISIONS) s.decisions = s.decisions.slice(0, Math.max(0, s.decisions.length - (n - MAX_DECISIONS)));
    logs += (s.handsLog || []).length;
    if (logs > MAX_HAND_LOGS && s.handsLog) s.handsLog = s.handsLog.slice(0, Math.max(0, s.handsLog.length - (logs - MAX_HAND_LOGS))); // old sessions have no hand list
  }
  save();
}
export function clearSessions() { state.sessions = []; save(); emit(); }

export const getProgress = () => state.progress;
export function saveProgress(p) { state.progress = p; save(); emit(); }

// Programme: booked training slots.
export const getSlots = () => state.program.slots;
export function saveSlots(slots) { state.program = { ...state.program, slots }; save(); emit(); }
// Custom slot categories [{ id, name, color }] and weekly goals in hours { [type]: h, total: h }.
export const getCategories = () => state.program.categories;
export function saveCategories(categories) { state.program = { ...state.program, categories }; save(); emit(); }
export const getGoals = () => state.program.goals;
export function saveGoals(goals) { state.program = { ...state.program, goals }; save(); emit(); }
// The player's own agenda, imported from an .ics file: { name, at, events: [{ title, start, end, allDay }] } or null.
export const getAgenda = () => state.program.agenda || null;
export function saveAgenda(agenda) { state.program = { ...state.program, agenda }; save(); emit(); }

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// The account's table size: 3, 6, 8 or 9 players.
export const tableSize = () => ([3, 8, 9].includes(state.settings.tableSize) ? state.settings.tableSize : 6);
