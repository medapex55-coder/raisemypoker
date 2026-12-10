// Programme: the weekly work plan. Slots of any length (by 30 minutes) are
// booked in a calendar, each with a type: grind, Leakfinder training, study,
// or a category of the player's own. A slot counts as worked hours once it is
// validated (training slots validate themselves when a Practice session ends).
// Training slots are filled with the spots Leakfinder marks as weak.
import { getDecisions, getTournaments } from './datastore.js';
import { analyzeDecisions, verdict, spotTitle, spotStory, keyMetric } from './leaks.js';
import { getSlots, saveSlots, getCategories, uid } from '../store.js';

export const SPOT_MINUTES = 30; // one spot per half hour of a training slot
export const STEP = 30; // slot granularity, minutes
const MIN = 60e3;
const DAY = 86400e3;

// Built-in slot types, in their fixed colour order; custom ones follow.
export const BUILTIN_TYPES = [
  { id: 'grind', name: 'Grind', icon: '🃏', color: '#5aa9ff' },
  { id: 'train', name: 'Entraînement', icon: '🎯', color: '#a78bfa' },
  { id: 'study', name: 'Étude / révision', icon: '📚', color: '#f472b6' },
];
export const CUSTOM_COLORS = ['#34d399', '#fbbf24', '#fb923c', '#22d3ee', '#94a3b8'];
const OTHER = { id: 'other', name: 'Autre', icon: '•', color: '#94a3b8' };
export const allTypes = (cats = getCategories()) => [...BUILTIN_TYPES, ...cats.map((c) => ({ icon: '•', ...c }))];
export const typeOf = (id, cats) => allTypes(cats).find((t) => t.id === id) || OTHER;

export const slotStart = (s) => new Date(s.start).getTime();
export const slotEnd = (s) => slotStart(s) + s.minutes * MIN;
export const doneMinutes = (s) => (s.done ? s.done.minutes ?? s.minutes : 0);

// Monday 00:00 of the week holding t, shifted by `offset` weeks.
export function weekStart(t = Date.now(), offset = 0) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + offset * 7);
  return d;
}

// Planned and worked minutes of a week, per type and in total.
export function weekHours(slots, start) {
  const from = start.getTime(), to = new Date(start).setDate(start.getDate() + 7);
  const by = {}, total = { planned: 0, done: 0 };
  for (const s of slots) {
    const t = slotStart(s);
    if (t < from || t >= to) continue;
    const r = (by[s.type] ||= { planned: 0, done: 0 });
    r.planned += s.minutes; r.done += doneMinutes(s);
    total.planned += s.minutes; total.done += doneMinutes(s);
  }
  return { by, total };
}

// Worked minutes per type for the `n` weeks ending with the one at `start`.
export function weeksHistory(slots, start, n = 12) {
  return [...Array(n)].map((_, i) => {
    const w = weekStart(start, i - n + 1);
    return { start: w, ...weekHours(slots, w) };
  });
}

export const fmtHours = (min) => {
  const hh = Math.floor(min / 60), mm = Math.round(min % 60);
  return mm ? `${hh}h${String(mm).padStart(2, '0')}` : `${hh}h`;
};
export { DAY };

// How urgent a weak spot is: the worse the score and the more hands it
// comes up in, the sooner it is worth training.
export const urgencyOf = (sp) => (1 - sp.avg) * Math.sqrt(sp.n);

// Weak spots from Leakfinder, most urgent first, with what Practice needs
// to rebuild them (one of the real decisions: seats, stack, open size).
export function rankSpots(spots) {
  return spots.filter((s) => verdict(s) === 'weak').map(spotTarget).sort((a, b) => b.urgency - a.urgency);
}

// A Leakfinder spot as Practice trains it (Programme, or "Étudier").
export function spotTarget(s) {
  const { sc, hp, vp, lp, s: stack, o, ko, r3 } = s.hands[0].d;
  return {
    key: s.key, title: `${spotTitle(s)} · ${s.group}`, story: spotStory(s), n: s.n, avg: s.avg, mistakes: s.mistakes,
    urgency: urgencyOf(s), metric: keyMetric(s), d: { sc, hp, vp, lp, s: stack, o, ko, r3 },
  };
}

// Every imported decision, with the KO flag of its tournament.
export function trainingDecisions() {
  const ko = new Map(getTournaments().map((t) => [t.tid, t.type === 'ko' || t.type === 'mystery']));
  return getDecisions().map((d) => ({ ...d, ko: ko.get(d.t) }));
}

export function spotsToFix() {
  const decisions = trainingDecisions();
  return decisions.length ? rankSpots(analyzeDecisions(decisions).spots) : [];
}

// The spots of each upcoming slot. Slots are filled in time order: the most
// urgent spots go to the next slot, the following ones to the slot after,
// and the list starts over when it runs out. A "random" slot gets them all.
export function planSlots(slots, spots, now = Date.now()) {
  const plan = new Map();
  let i = 0;
  for (const s of slots.filter((x) => x.type === 'train' && !x.done && slotEnd(x) > now).sort((a, b) => slotStart(a) - slotStart(b))) {
    if (s.random) { plan.set(s.id, spots.slice()); continue; }
    const pick = [];
    for (let j = 0; j < Math.max(1, s.minutes / SPOT_MINUTES) && spots.length; j++) pick.push(spots[(i++) % spots.length]);
    plan.set(s.id, [...new Set(pick)]);
  }
  return plan;
}

// Does [start, start + minutes) cross a slot (other than `skip`)?
export const overlaps = (slots, start, minutes, skip = null) =>
  slots.some((s) => s.id !== skip && slotStart(s) < start + minutes * MIN && start < slotEnd(s));

// The longest a slot starting at t can last: up to the next slot or midnight.
export function maxMinutes(slots, t, skip = null) {
  const midnight = new Date(t); midnight.setHours(24, 0, 0, 0);
  let end = midnight.getTime();
  for (const s of slots) if (s.id !== skip && slotStart(s) >= t) end = Math.min(end, slotStart(s));
  return Math.max(0, Math.floor((end - t) / MIN / STEP) * STEP);
}

// start: local "YYYY-MM-DDTHH:MM".
export function addSlot({ start, minutes = 60, type = 'train', title = '', random = false }) {
  const t = new Date(start).getTime();
  if (minutes < STEP || overlaps(getSlots(), t, minutes)) return null;
  const slot = { id: uid(), start, minutes, type, title: title.trim(), random: type === 'train' && !!random, done: null };
  saveSlots([...getSlots(), slot]);
  return slot;
}
export function updateSlot(id, patch) {
  const s = getSlots().find((x) => x.id === id);
  if (!s) return null;
  const next = { ...s, ...patch };
  if (overlaps(getSlots(), slotStart(next), next.minutes, id)) return null;
  if (next.type !== 'train') next.random = false;
  saveSlots(getSlots().map((x) => (x.id === id ? next : x)));
  return next;
}
export const removeSlot = (id) => saveSlots(getSlots().filter((s) => s.id !== id));
// Validates a slot: its worked minutes count in the week's hours. `add` sums
// the minutes of several Practice sessions played in the same slot.
export function markSlotDone(id, summary = {}, { add = false } = {}) {
  saveSlots(getSlots().map((s) => {
    if (s.id !== id) return s;
    const minutes = add && s.done ? (s.done.minutes ?? 0) + (summary.minutes ?? 0) : summary.minutes ?? s.minutes;
    return { ...s, done: { at: new Date().toISOString(), ...(add ? s.done : null), ...summary, minutes } };
  }));
}
export const unmarkSlot = (id) => saveSlots(getSlots().map((s) => (s.id === id ? { ...s, done: null } : s)));
