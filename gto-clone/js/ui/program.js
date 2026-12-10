// Programme: plan the work week. Slots of any length (by 30 minutes) are booked
// in a Monday–Sunday calendar, each with a type (grind, Leakfinder training,
// study, or a custom category). A slot counts as worked once validated; the
// week shows worked vs planned hours per type against weekly goals, with the
// last weeks' history. Training slots are filled with Leakfinder's spots to fix
// and launch a Practice session. The player's agenda (Google, Outlook) comes in
// as an .ics file and shows as busy time; slots go out by link or .ics.
import { h, mount, pct, modal, toast } from './dom.js';
import { getSlots, getCategories, saveCategories, getGoals, saveGoals, getAgenda, saveAgenda, uid } from '../store.js';
import { parseICS, googleLink, outlookLink, downloadICS } from '../data/agenda.js';
import {
  spotsToFix, trainingDecisions, planSlots, addSlot, updateSlot, removeSlot, markSlotDone, unmarkSlot, overlaps, maxMinutes,
  slotStart, slotEnd, doneMinutes, weekStart, weekHours, weeksHistory, fmtHours, allTypes, typeOf, BUILTIN_TYPES, CUSTOM_COLORS, SPOT_MINUTES, STEP, DAY,
} from '../data/program.js';
import { prepareSpots } from '../data/leaks.js';
import { startProgram } from './practice.js';

const ROW = 18; // px per half hour
const ui = { week: 0 }; // weeks from the current one
let root = null;
let spots = null; // spots to fix, computed once per visit (the analysis takes a moment)

const pad = (n) => String(n).padStart(2, '0');
const localKey = (d, min) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
const dayLabel = (d) => d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const timeLabel = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const whenLabel = (s) => `${dayLabel(new Date(slotStart(s)))} · ${timeLabel(slotStart(s))} → ${timeLabel(slotEnd(s))}`;
const dateLong = (d) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
const slotName = (s) => s.title || typeOf(s.type).name;
const swatch = (t) => h('span.swatch', { style: { '--c': t.color }, 'aria-hidden': 'true' });
// A slot as an agenda event.
const slotEvent = (s) => ({ id: s.id, title: `${typeOf(s.type).icon} ${slotName(s)}`, start: slotStart(s), end: slotEnd(s), note: [typeOf(s.type).name, s.note].filter(Boolean).join(' · ') + '\nPlanifié dans RaiseMyPoker > Programme' });
// Agenda events crossing [from, to).
const busyBetween = (from, to) => (getAgenda()?.events || []).filter((e) => e.start < to && e.end > from);

export async function renderProgram(el) {
  root = el;
  const label = h('span', 'Analyse de tes mains…');
  mount(root, h('div.panel.loading', h('div.spinner'), label));
  await prepareSpots(trainingDecisions(), (x) => { label.textContent = `Analyse de tes mains… ${Math.round(x * 100)} %`; });
  if (root !== el || !el.isConnected) return; // the page was left meanwhile
  spots = spotsToFix();
  render();
}

function urgencyTag(i, n) {
  const k = n <= 1 ? 0 : Math.floor((3 * i) / n);
  return h('span.urgency.u' + k, ['Urgent', 'Important', 'À revoir'][k]);
}

function render() {
  if (!root) return;
  const slots = getSlots();
  const plan = planSlots(slots, spots);
  const now = Date.now();
  const start = weekStart(now, ui.week);
  const upcoming = slots.filter((s) => !s.done && slotEnd(s) > now).sort((a, b) => slotStart(a) - slotStart(b));
  const toValidate = slots.filter((s) => !s.done && slotStart(s) <= now).sort((a, b) => slotStart(b) - slotStart(a));
  const hasTrain = slots.some((s) => s.type === 'train' && !s.done && slotEnd(s) > now);
  mount(root, h('div.program-page',
    h('div.setup-head.row.between',
      h('div', h('h1', 'Programme'),
        h('p.muted', 'Planifie tes semaines : grind, entraînement, étude et le reste. Clique sur le calendrier pour poser un créneau, valide-le une fois fait : tes heures travaillées se comptent toutes seules.')),
      h('div.row.gap',
        h('button.btn.secondary.sm', { type: 'button', on: { click: () => agendaDialog(start) } }, '📆 Agenda'),
        h('button.btn.secondary.sm', { type: 'button', on: { click: goalsDialog } }, '🎯 Objectifs'),
        h('button.btn.secondary.sm', { type: 'button', on: { click: categoriesDialog } }, '🏷️ Catégories'))),
    weekSummary(slots, start),
    calendar(slots, plan, start),
    h('div.two-col',
      h('section.panel', h('div.panel-title', `À valider (${toValidate.length})`),
        toValidate.length ? h('ul.slot-list', toValidate.slice(0, 12).map((s) => validateCard(s))) : h('p.small.muted', 'Rien à valider : tous tes créneaux passés sont comptés.')),
      h('section.panel', h('div.panel-title', 'Prochains créneaux'),
        upcoming.length ? h('ul.slot-list', upcoming.slice(0, 8).map((s) => slotCard(s, plan.get(s.id) || []))) : h('p.small.muted', 'Aucun créneau prévu. Clique sur une case libre du calendrier.'))),
    history(slots, start),
    spotsPanel(hasTrain)));
  const body = root.querySelector('.cal-body');
  if (body) body.scrollTop = ui.scroll ?? 14 * 2 * ROW; // afternoon and evening in view; kept across re-renders
  body?.addEventListener('scroll', () => { ui.scroll = body.scrollTop; });
}

// ---------- week summary: worked vs planned vs goal ----------
function weekSummary(slots, start) {
  const { by, total } = weekHours(slots, start);
  const goals = getGoals();
  const known = allTypes();
  const types = known.filter((t) => by[t.id] || goals[t.id]);
  const other = Object.keys(by).filter((id) => !known.some((t) => t.id === id)); // deleted categories
  const rows = [...types, ...(other.length ? [typeOf('other')] : [])].map((t) => {
    const r = t.id === 'other' ? other.reduce((a, id) => ({ planned: a.planned + by[id].planned, done: a.done + by[id].done }), { planned: 0, done: 0 }) : by[t.id] || { planned: 0, done: 0 };
    return hoursRow(t, r, (goals[t.id] || 0) * 60);
  });
  const goalTotal = (goals.total || 0) * 60;
  const end = new Date(start); end.setDate(start.getDate() + 6);
  return h('section.panel.week-sum',
    h('div.row.between.wrap',
      h('div.panel-title', `Semaine du ${dateLong(start)} au ${dateLong(end)}`),
      h('div.week-nav', weekNav())),
    h('div.week-total',
      h('div', h('div.stat-label', 'Heures travaillées'), h('div.big-hours', fmtHours(total.done)),
        h('div.small.muted', `sur ${fmtHours(total.planned)} prévues${goalTotal ? ` · objectif ${fmtHours(goalTotal)}` : ''}`)),
      h('div.grow', bar(total.done, total.planned, goalTotal, 'var(--accent)'),
        goalTotal ? h('div.small.muted', total.done >= goalTotal ? '✓ Objectif de la semaine atteint' : `Encore ${fmtHours(goalTotal - total.done)} pour l'objectif`) : h('div.small.muted', 'Fixe un objectif d\'heures avec le bouton Objectifs.'))),
    rows.length ? h('div.hours-rows', rows) : h('p.small.muted', 'Aucun créneau cette semaine.'));
}

function hoursRow(t, r, goal) {
  return h('div.hours-row',
    h('div.hours-name', swatch(t), h('span', t.name)),
    bar(r.done, r.planned, goal, t.color),
    h('div.hours-val', h('strong', fmtHours(r.done)), h('span.muted', ` / ${fmtHours(r.planned)} prévu${goal ? ` · obj. ${fmtHours(goal)}` : ''}`)));
}

// Worked (solid) and planned (faint) on one track; the goal is a tick.
function bar(done, planned, goal, color) {
  const scale = Math.max(goal, planned, done, 1);
  const w = (x) => `${Math.min(100, (x / scale) * 100)}%`;
  return h('div.hbar', { style: { '--c': color }, role: 'img', 'aria-label': `${fmtHours(done)} faites sur ${fmtHours(planned)} prévues${goal ? `, objectif ${fmtHours(goal)}` : ''}` },
    h('span.hbar-plan', { style: { width: w(planned) } }),
    h('span.hbar-done', { style: { width: w(done) } }),
    goal ? h('span.hbar-goal', { style: { left: w(goal) } }) : null);
}

function weekNav() {
  return [
    h('button.btn.ghost.sm', { type: 'button', 'aria-label': 'Semaine précédente', on: { click: () => { ui.week--; render(); } } }, '◀'),
    ui.week ? h('button.btn.ghost.sm', { type: 'button', on: { click: () => { ui.week = 0; render(); } } }, 'Cette semaine') : null,
    h('button.btn.ghost.sm', { type: 'button', 'aria-label': 'Semaine suivante', on: { click: () => { ui.week++; render(); } } }, '▶'),
  ];
}

// ---------- calendar ----------
function calendar(slots, plan, start) {
  const days = [...Array(7)].map((_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  const now = Date.now();
  const cells = [h('div.cal-corner')];
  days.forEach((d, col) => {
    const dayFrom = d.getTime(), dayTo = new Date(d).setDate(d.getDate() + 1);
    const busy = busyBetween(dayFrom, dayTo);
    const allDay = busy.filter((e) => e.allDay);
    cells.push(h('div.cal-day' + (d.toDateString() === new Date().toDateString() ? '.today' : ''), {
      style: { gridColumn: col + 2, gridRow: 1 }, title: allDay.length ? allDay.map((e) => e.title).join('\n') : null,
    }, h('span', dayLabel(d)), allDay.length ? h('span.cal-allday', `📌 ${allDay[0].title}${allDay.length > 1 ? ` +${allDay.length - 1}` : ''}`) : null));
    // The player's own agenda: grey blocks under the slots, the cells stay clickable.
    for (const e of busy.filter((x) => !x.allDay)) {
      const a = Math.max(e.start, dayFrom), b = Math.min(e.end, dayTo);
      const row = Math.floor((a - dayFrom) / (STEP * 60e3));
      const span = Math.max(1, Math.ceil((b - dayFrom) / (STEP * 60e3)) - row);
      cells.push(h('div.cal-busy', { style: { gridColumn: col + 2, gridRow: `${row + 2} / span ${Math.min(span, 48 - row)}` }, 'aria-hidden': 'true' },
        h('span', `${timeLabel(e.start)} ${e.title}`)));
    }
    for (let r = 0; r < 48; r++) {
      const key = localKey(d, r * STEP);
      const t = new Date(key).getTime();
      const busy = overlaps(slots, t, STEP);
      const pastCell = t + STEP * 60e3 <= now;
      const cls = '.cal-cell' + (r % 2 ? '.half' : '');
      cells.push(busy || pastCell
        ? h('div' + cls + (pastCell ? '.past' : ''), { style: { gridColumn: col + 2, gridRow: r + 2 } })
        : h('button' + cls + '.free', {
          type: 'button', style: { gridColumn: col + 2, gridRow: r + 2 }, 'aria-label': `Planifier ${dayLabel(d)} à ${timeLabel(t)}`,
          on: { click: () => slotDialog(null, key) },
        }));
    }
  });
  for (let hr = 0; hr < 24; hr++) cells.push(h('div.cal-hour', { style: { gridColumn: 1, gridRow: `${hr * 2 + 2} / span 2` } }, `${pad(hr)}:00`));
  for (const s of slots) {
    const t = slotStart(s);
    const col = days.findIndex((d) => d.toDateString() === new Date(t).toDateString());
    if (col < 0) continue;
    const st = new Date(t);
    const row = st.getHours() * 2 + Math.floor(st.getMinutes() / STEP);
    const span = Math.max(1, Math.min(Math.round(s.minutes / STEP), 48 - row));
    const ty = typeOf(s.type);
    const list = plan.get(s.id) || [];
    const state = s.done ? '.done' : slotEnd(s) <= now ? '.missed' : t <= now ? '.live' : '';
    const sub = s.done ? `✓ ${fmtHours(doneMinutes(s))} faites` : slotEnd(s) <= now ? 'À valider'
      : s.type === 'train' ? (s.random ? 'Aléatoire' : list.length ? list.map((x) => x.title.split(' · ')[0]).join(', ') : 'À remplir') : ty.name;
    cells.push(h('button.cal-slot' + state + (span < 2 ? '.tiny' : ''), {
      type: 'button', style: { gridColumn: col + 2, gridRow: `${row + 2} / span ${span}`, '--c': ty.color },
      'aria-label': `${slotName(s)}, ${whenLabel(s)}${s.done ? ', fait' : ''}`, on: { click: () => slotDialog(s) },
    }, h('strong', `${ty.icon} ${slotName(s)}`), span >= 2 ? h('span.small', `${timeLabel(t)} · ${fmtHours(s.minutes)} · ${sub}`) : null));
  }
  return h('section.panel.cal',
    h('div.row.between.cal-head',
      h('div.cal-legend', allTypes().map((t) => h('span.type-key', swatch(t), t.name))),
      h('div.week-nav', weekNav())),
    h('div.cal-body', h('div.cal-grid', cells)));
}

// ---------- lists ----------
function slotCard(s, list) {
  const live = slotStart(s) <= Date.now();
  const ty = typeOf(s.type);
  const train = s.type === 'train';
  return h('li.slot-card' + (live ? '.live' : ''),
    h('div.grow',
      h('div.row.gap', swatch(ty), h('strong', slotName(s)), live ? h('span.badge.pos', 'En cours') : null, s.random ? h('span.pill', 'Aléatoire') : null),
      h('div.small.muted', `${whenLabel(s)} · ${fmtHours(s.minutes)}`),
      train ? h('div.small.muted', list.length ? list.map((x) => x.title).join(' · ') : 'Pas encore de spot à corriger.') : s.note ? h('div.small.muted', s.note) : null),
    train
      ? h('button.btn.primary.sm', { type: 'button', disabled: !list.length, on: { click: () => launch(s, list) } }, 'Lancer')
      : h('button.btn.ghost.sm', { type: 'button', on: { click: () => slotDialog(s) } }, 'Modifier'));
}

function validateCard(s) {
  const ty = typeOf(s.type);
  return h('li.slot-card',
    h('div.grow',
      h('div.row.gap', swatch(ty), h('strong', slotName(s))),
      h('div.small.muted', `${whenLabel(s)} · ${fmtHours(s.minutes)} prévues`)),
    h('button.btn.primary.sm', { type: 'button', 'aria-label': `Valider ${slotName(s)} (${fmtHours(s.minutes)})`, on: { click: () => { markSlotDone(s.id, { minutes: s.minutes }); render(); } } }, '✓ Fait'),
    h('button.btn.ghost.sm', { type: 'button', on: { click: () => slotDialog(s) } }, 'Ajuster'));
}

function spotsPanel(open) {
  return h('details.panel.spots-panel', { open },
    h('summary.panel-title', `Spots à corriger pour tes entraînements (${spots.length})`),
    spots.length ? h('ol.fix-list', spots.map((sp, i) => h('li',
      h('div.row.between', h('strong', sp.title), urgencyTag(i, spots.length)),
      h('div.small.muted', sp.metric ? `${sp.metric.label} : toi ${pct(sp.metric.you, 0)}, cible ${pct(sp.metric.target, 0)}` : sp.story),
      h('div.small.muted', `${sp.n} mains · score ${pct(sp.avg, 0)} · ${sp.mistakes} erreurs`))))
      : h('div',
        h('p.small.muted', 'Les créneaux Entraînement se remplissent avec les points faibles de Leakfinder. Importe tes tournois avec leurs historiques de mains dans Mes données : ils se rempliront dès qu\'un point faible apparaît.'),
        h('div.row.gap', h('a.btn.secondary.sm', { href: '#/data' }, 'Mes données'), h('a.btn.ghost.sm', { href: '#/leaks' }, 'Leakfinder'))));
}

// ---------- history: worked hours per week, stacked by type ----------
function history(slots, start) {
  const weeks = weeksHistory(slots, start, 12);
  const types = allTypes();
  const ids = new Set(weeks.flatMap((w) => Object.keys(w.by).filter((id) => w.by[id].done)));
  const shown = [...types.filter((t) => ids.has(t.id)), ...([...ids].some((id) => !types.some((t) => t.id === id)) ? [typeOf('other')] : [])];
  const minutesOf = (w, t) => (t.id === 'other'
    ? Object.entries(w.by).filter(([id]) => !types.some((x) => x.id === id)).reduce((a, [, r]) => a + r.done, 0)
    : w.by[t.id]?.done || 0);
  const goal = (getGoals().total || 0) * 60;
  const max = Math.max(goal, ...weeks.map((w) => w.total.done), 60);
  const worked = weeks.filter((w) => w.total.done).map((w) => w.total.done);
  return h('section.panel.history',
    h('div.row.between.wrap', h('div.panel-title', 'Heures travaillées, 12 dernières semaines'),
      worked.length ? h('div.small.muted', `Moyenne : ${fmtHours(worked.reduce((a, b) => a + b, 0) / worked.length)} par semaine travaillée`) : null),
    h('div.hist',
      goal ? h('div.hist-goal', { style: { '--g': goal / max } }, h('span', `objectif ${fmtHours(goal)}`)) : null,
      weeks.map((w) => {
        const tip = [`Semaine du ${dateLong(w.start)}`, ...shown.filter((t) => minutesOf(w, t)).map((t) => `${t.name} : ${fmtHours(minutesOf(w, t))}`), `Total : ${fmtHours(w.total.done)} / ${fmtHours(w.total.planned)} prévues`].join('\n');
        const sel = w.start.getTime() === start.getTime();
        return h('button.hist-col' + (sel ? '.sel' : ''), {
          type: 'button', title: tip, 'aria-label': tip.replace(/\n/g, ', '),
          on: { click: () => { ui.week = Math.round((w.start - weekStart()) / (7 * DAY)); render(); } },
        },
        h('div.hist-area',
          sel && w.total.done ? h('span.hist-v', fmtHours(w.total.done)) : null,
          h('div.hist-stack', { style: { height: `${(w.total.done / max) * 100}%` } },
            shown.slice().reverse().map((t) => (minutesOf(w, t) ? h('span', { style: { flexGrow: minutesOf(w, t), background: t.color } }) : null)))),
        h('span.hist-x', w.start.toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' })));
      })),
    shown.length ? h('div.cal-legend', shown.map((t) => h('span.type-key', swatch(t), t.name)))
      : h('p.small.muted', 'Valide tes créneaux pour voir tes heures semaine après semaine.'));
}

// ---------- dialogs ----------
function launch(s, list) {
  startProgram({ slotId: s.id, spots: list, random: s.random, until: slotEnd(s) });
  location.hash = '#/practice';
}

function stepper(label, value, min, max, step, onChange) {
  return h('div.stepper', { role: 'group', 'aria-label': label },
    h('button.btn.ghost.sm', { type: 'button', 'aria-label': `${label} : moins`, disabled: value <= min, on: { click: () => onChange(Math.max(min, value - step)) } }, '−'),
    h('strong', fmtHours(value)),
    h('button.btn.ghost.sm', { type: 'button', 'aria-label': `${label} : plus`, disabled: value >= max, on: { click: () => onChange(Math.min(max, value + step)) } }, '+'));
}

// New slot (s = null, at `key`) or an existing one: type, title, length,
// and for a slot that has started, the time really worked.
function slotDialog(s, key) {
  const isNew = !s;
  const t = isNew ? new Date(key).getTime() : slotStart(s);
  const d = isNew
    ? { type: ui.lastType || 'grind', title: '', note: '', minutes: 0, random: false }
    : { type: s.type, title: s.title || '', note: s.note || '', minutes: s.minutes, random: !!s.random };
  const max = maxMinutes(getSlots(), t, s?.id);
  if (isNew) d.minutes = Math.min(max, d.type === 'grind' ? 180 : 60);
  const started = t <= Date.now();
  let worked = s?.done ? doneMinutes(s) : s?.minutes || 0;
  const body = h('div.book');
  const dlg = modal(isNew ? `Planifier ${dayLabel(new Date(t))} à ${timeLabel(t)}` : whenLabel(s), body);
  const save = () => {
    const patch = { type: d.type, title: d.title.trim(), note: d.note.trim(), minutes: d.minutes, random: d.random };
    if (isNew) { ui.lastType = d.type; addSlot({ start: key, ...patch }); } else updateSlot(s.id, patch);
  };
  const draw = () => {
    const train = d.type === 'train';
    const cur = s && getSlots().find((x) => x.id === s.id);
    const preview = train ? planSlots([...getSlots().filter((x) => x.id !== s?.id), { id: 'new', start: isNew ? key : s.start, minutes: d.minutes, type: 'train', random: d.random, done: null }], spots).get('new') || [] : [];
    mount(body, 
      h('div.field', h('div.field-label', 'Type'),
        h('div.type-picks', { role: 'radiogroup', 'aria-label': 'Type' }, allTypes().map((ty) => h('button.type-pick' + (ty.id === d.type ? '.on' : ''), {
          type: 'button', role: 'radio', 'aria-checked': String(ty.id === d.type), style: { '--c': ty.color },
          on: { click: () => { d.type = ty.id; draw(); } },
        }, swatch(ty), `${ty.icon} ${ty.name}`)))),
      h('div.field', h('label.field-label', { for: 'slot-title' }, 'Titre'),
        h('input.text#slot-title', { value: d.title, placeholder: train ? 'Entraînement' : d.type === 'grind' ? 'ex. Session MTT, 6 tables' : 'Optionnel', maxLength: 60, on: { input: (e) => { d.title = e.target.value; } } })),
      h('div.field', h('div.field-label', 'Durée prévue'),
        h('div.row.gap', stepper('Durée prévue', d.minutes, STEP, max, STEP, (v) => { d.minutes = v; draw(); }),
          h('span.small.muted', `${timeLabel(t)} → ${timeLabel(t + d.minutes * 60e3)}`))),
      (() => {
        const clash = busyBetween(t, t + d.minutes * 60e3).filter((e) => !e.allDay);
        return clash.length ? h('p.small.warn', `⚠ En même temps dans ton agenda : ${clash.map((e) => `${e.title} (${timeLabel(e.start)})`).join(', ')}`) : null;
      })(),
      train ? null : h('div.field', h('label.field-label', { for: 'slot-note' }, 'Note'),
        h('input.text#slot-note', { value: d.note, placeholder: 'Optionnel', maxLength: 120, on: { input: (e) => { d.note = e.target.value; } } })),
      train ? h('label.check', h('input', { type: 'checkbox', checked: d.random, on: { change: (e) => { d.random = e.target.checked; draw(); } } }),
        ' M\'entraîner sur tous les spots à corriger, au hasard') : null,
      train && !cur?.done ? h('div',
        h('div.panel-title', d.random ? 'Tous tes spots à corriger, mélangés' : `Spots prévus (un par ${SPOT_MINUTES} min), du plus urgent au moins urgent`),
        preview.length ? h('ol.small', preview.map((x) => h('li', x.title))) : h('p.small.muted', 'Aucun spot à corriger pour l\'instant : le créneau se remplira quand Leakfinder en trouvera.')) : null,
      !isNew && started ? h('div.validate-box',
        h('div.panel-title', 'Temps réellement travaillé'),
        cur?.done
          ? h('div.row.between.wrap', h('span', `✓ Validé : ${fmtHours(doneMinutes(cur))}${cur.done.decisions ? ` · ${cur.done.decisions} décisions, score ${pct(cur.done.score, 0)}` : ''}`),
            h('button.btn.ghost.sm', { type: 'button', on: { click: () => { unmarkSlot(s.id); render(); draw(); } } }, 'Annuler la validation'))
          : null,
        h('div.row.gap.wrap', stepper('Temps travaillé', worked, 0, 24 * 60, 15, (v) => { worked = v; draw(); }),
          h('button.btn.primary.sm', { type: 'button', on: { click: () => { save(); markSlotDone(s.id, { minutes: worked }); dlg.close(); render(); } } }, cur?.done ? 'Corriger' : `Valider ${fmtHours(worked)}`))) : null,
      cur ? (() => {
        const ev = slotEvent({ ...cur, ...d, title: d.title.trim(), note: d.note.trim() });
        return h('div.agenda-links',
          h('span.field-label', 'Ajouter à mon agenda'),
          h('a.btn.ghost.sm', { href: googleLink(ev), target: '_blank', rel: 'noopener' }, 'Google'),
          h('a.btn.ghost.sm', { href: outlookLink(ev), target: '_blank', rel: 'noopener' }, 'Outlook'),
          h('a.btn.ghost.sm', { href: outlookLink(ev, true), target: '_blank', rel: 'noopener', title: 'Compte Outlook professionnel ou scolaire (Microsoft 365)' }, 'Outlook pro'),
          h('button.btn.ghost.sm', { type: 'button', on: { click: () => downloadICS([ev], `creneau-${cur.start.slice(0, 10)}.ics`) } }, 'Fichier .ics'));
      })() : null,
      h('div.row.end.gap.wrap',
        isNew ? null : h('button.btn.ghost', { type: 'button', on: { click: () => { removeSlot(s.id); dlg.close(); render(); } } }, 'Supprimer'),
        h('button.btn.ghost', { type: 'button', on: { click: () => dlg.close() } }, 'Annuler'),
        train && !isNew && !cur?.done && slotEnd(s) > Date.now()
          ? h('button.btn.secondary', { type: 'button', disabled: !preview.length, on: { click: () => { save(); dlg.close(); launch(getSlots().find((x) => x.id === s.id), preview); } } }, 'Lancer l\'entraînement') : null,
        h('button.btn.primary', { type: 'button', disabled: d.minutes < STEP, on: { click: () => { save(); dlg.close(); render(); } } }, isNew ? 'Planifier' : 'Enregistrer')));
  };
  draw();
}

// Agenda: send the week's slots out (.ics), bring the player's agenda in (.ics).
function agendaDialog(start) {
  const body = h('div.book');
  const dlg = modal('Agenda Google ou Outlook', body);
  const weekEnd = new Date(start).setDate(start.getDate() + 7);
  const draw = () => {
    const ag = getAgenda();
    const week = getSlots().filter((s) => slotStart(s) >= start.getTime() && slotStart(s) < weekEnd).sort((a, b) => slotStart(a) - slotStart(b));
    const upcoming = getSlots().filter((s) => slotEnd(s) > Date.now());
    const file = h('input', { type: 'file', accept: '.ics,text/calendar', hidden: true, on: { change: (e) => importFile(e.target.files[0]) } });
    const importFile = async (f) => {
      if (!f) return;
      const events = parseICS(await f.text());
      if (!events.length) { toast('Aucun événement trouvé dans ce fichier (ou rien entre il y a 3 mois et dans 1 an).'); return; }
      saveAgenda({ name: f.name, at: new Date().toISOString(), events: events.slice(0, 3000) });
      toast(`${events.length} événements importés de ton agenda.`);
      draw(); render();
    };
    mount(body,
      h('section.agenda-part',
        h('div.panel-title', 'Envoyer mes créneaux vers mon agenda'),
        h('p.small.muted', 'Télécharge un fichier .ics, puis importe-le : Google Agenda > ⚙ Paramètres > Importer et exporter > Importer ; Outlook > Ajouter un calendrier > Charger à partir d\'un fichier. Pour un seul créneau, ouvre-le dans le calendrier : il a ses boutons Google et Outlook.'),
        h('div.row.gap.wrap',
          h('button.btn.primary.sm', { type: 'button', disabled: !week.length, on: { click: () => downloadICS(week.map(slotEvent), `programme-${localKey(start, 0).slice(0, 10)}.ics`) } }, `Cette semaine (${week.length})`),
          h('button.btn.secondary.sm', { type: 'button', disabled: !upcoming.length, on: { click: () => downloadICS(upcoming.map(slotEvent), 'programme-a-venir.ics') } }, `Tous les créneaux à venir (${upcoming.length})`)),
        h('p.small.muted', 'Réimporter le même fichier met à jour les créneaux déjà envoyés au lieu de les doubler (dans Outlook, selon la version).')),
      h('section.agenda-part',
        h('div.panel-title', 'Voir mon agenda dans le Programme'),
        h('p.small.muted', 'Récupère ton agenda en fichier .ics puis dépose-le ici : tes rendez-vous apparaissent en gris dans le calendrier.'),
        h('ul.small.muted.agenda-how',
          h('li', h('strong', 'Google Agenda : '), '⚙ Paramètres > Importer et exporter > Exporter. Tu reçois un .zip : ouvre-le et prends le fichier .ics.'),
          h('li', h('strong', 'Outlook.com : '), '⚙ Paramètres > Calendrier > Calendriers partagés > Publier un calendrier, choisis « Peut afficher tous les détails », puis ouvre le lien ICS dans ton navigateur : il télécharge le fichier.'),
          h('li', h('strong', 'Outlook sur PC : '), 'Fichier > Enregistrer le calendrier.')),
        h('div.dropzone.agenda-drop', {
          tabindex: 0, role: 'button', 'aria-label': 'Choisir un fichier .ics',
          on: {
            click: () => file.click(), keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } },
            dragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); }, dragleave: (e) => e.currentTarget.classList.remove('over'),
            drop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); importFile(e.dataTransfer.files[0]); },
          },
        }, '📂 Dépose ton fichier .ics ici ou clique pour le choisir', file),
        ag ? h('div.row.between.wrap',
          h('span.small', `✓ ${ag.events.length} événements de « ${ag.name} », importés le ${new Date(ag.at).toLocaleDateString('fr-FR')}. Réimporte le fichier quand ton agenda change.`),
          h('button.btn.ghost.sm', { type: 'button', on: { click: () => { saveAgenda(null); draw(); render(); } } }, 'Retirer mon agenda')) : null),
      h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => dlg.close() } }, 'Fermer')));
  };
  draw();
}

function goalsDialog() {
  const g = { ...getGoals() };
  const input = (id, label) => h('div.field', h('label.field-label', { for: 'goal-' + id }, label),
    h('div.row.gap', h('input.text.num#goal-' + id, {
      type: 'number', min: 0, max: 100, step: 0.5, value: g[id] || '', placeholder: '–',
      on: { input: (e) => { const v = parseFloat(e.target.value); if (v > 0) g[id] = Math.min(100, v); else delete g[id]; } },
    }), h('span.small.muted', 'heures / semaine')));
  const dlg = modal('Objectifs de la semaine', h('div.book',
    h('p.small.muted', 'Les heures que tu veux faire chaque semaine. Laisse vide pour ne pas fixer d\'objectif.'),
    input('total', 'Total'),
    allTypes().map((t) => input(t.id, `${t.icon} ${t.name}`)),
    h('div.row.end.gap',
      h('button.btn.ghost', { type: 'button', on: { click: () => dlg.close() } }, 'Annuler'),
      h('button.btn.primary', { type: 'button', on: { click: () => { saveGoals(g); dlg.close(); render(); } } }, 'Enregistrer'))));
}

function categoriesDialog() {
  const cats = getCategories().map((c) => ({ ...c }));
  const body = h('div.book');
  const dlg = modal('Catégories', body);
  const nextColor = () => CUSTOM_COLORS.find((c) => !cats.some((x) => x.color === c)) || CUSTOM_COLORS[cats.length % CUSTOM_COLORS.length];
  const draw = () => {
    const name = h('input.text#cat-new', { placeholder: 'ex. Sport, Mental game, Vidéos', maxLength: 30, 'aria-label': 'Nouvelle catégorie' });
    const add = () => { const v = name.value.trim(); if (!v) return; cats.push({ id: 'c-' + uid(), name: v, color: nextColor() }); draw(); body.querySelector('#cat-new')?.focus(); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    mount(body, 
      h('p.small.muted', 'Grind, Entraînement et Étude sont toujours là. Ajoute tes propres catégories : elles apparaissent dans le calendrier, les objectifs et le bilan.'),
      h('ul.cat-list', BUILTIN_TYPES.map((t) => h('li', swatch(t), h('span.grow', `${t.icon} ${t.name}`), h('span.small.muted', 'intégrée'))),
        cats.map((c, i) => h('li', swatch(c),
          h('input.text.grow', { value: c.name, 'aria-label': 'Nom de la catégorie', maxLength: 30, on: { input: (e) => { c.name = e.target.value; } } }),
          h('div.colors', { role: 'radiogroup', 'aria-label': `Couleur de ${c.name}` }, CUSTOM_COLORS.map((col) => h('button.color-dot' + (col === c.color ? '.on' : ''), {
            type: 'button', role: 'radio', 'aria-checked': String(col === c.color), 'aria-label': col, style: { '--c': col }, on: { click: () => { c.color = col; draw(); } },
          }))),
          h('button.icon-btn', { type: 'button', 'aria-label': `Supprimer ${c.name}`, on: { click: () => { cats.splice(i, 1); draw(); } } }, '✕')))),
      h('div.row.gap', name, h('button.btn.secondary.sm', { type: 'button', on: { click: add } }, 'Ajouter')),
      h('p.small.muted', 'Supprimer une catégorie garde ses créneaux : ils passent dans « Autre ».'),
      h('div.row.end.gap',
        h('button.btn.ghost', { type: 'button', on: { click: () => dlg.close() } }, 'Annuler'),
        h('button.btn.primary', { type: 'button', on: { click: () => { saveCategories(cats.filter((c) => c.name.trim()).map((c) => ({ ...c, name: c.name.trim() }))); dlg.close(); render(); } } }, 'Enregistrer')));
  };
  draw();
}
