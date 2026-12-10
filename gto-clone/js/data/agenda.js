// Agenda, without any account: Programme slots go out to Google Calendar or
// Outlook through their public "new event" links or an .ics file, and the
// player's own agenda comes in from an .ics export, shown as busy time.

const MIN = 60e3;
const DAY = 86400e3;
const pad = (n) => String(n).padStart(2, '0');

// 20261210T190000Z
const utcStamp = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`; };
const icsText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
// Lines longer than 75 octets are folded (RFC 5545), continuation lines start with a space.
function fold(line) {
  const out = [];
  let cur = '', bytes = 0;
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length;
    if (bytes + b > 74) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

// One event per slot: { id, title, start (ms), end (ms), note }.
export function toICS(events, calName = 'RaiseMyPoker · Programme') {
  const now = utcStamp(Date.now());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RaiseMyPoker//Programme//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(calName)}`];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.id}@raisemypoker`, `DTSTAMP:${now}`, `DTSTART:${utcStamp(e.start)}`, `DTEND:${utcStamp(e.end)}`, `SUMMARY:${icsText(e.title)}`);
    if (e.note) lines.push(`DESCRIPTION:${icsText(e.note)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function googleLink(e) {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates: `${utcStamp(e.start)}/${utcStamp(e.end)}`, details: e.note || '' });
  return `https://calendar.google.com/calendar/render?${q}`;
}
// Personal accounts (outlook.com / hotmail); `work` for Microsoft 365 accounts.
export function outlookLink(e, work = false) {
  const q = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject: e.title, startdt: new Date(e.start).toISOString(), enddt: new Date(e.end).toISOString(), body: e.note || '' });
  return `https://outlook.${work ? 'office' : 'live'}.com/calendar/0/deeplink/compose?${q}`;
}

export function downloadICS(events, filename) {
  const url = URL.createObjectURL(new Blob([toICS(events)], { type: 'text/calendar;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- reading an .ics export ----------
const unescape = (s) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

// "20261210T190000Z" → UTC; "20261210T190000" (with or without TZID) → local
// time (the player's own zone, right for an export of their own agenda);
// "20261210" → local midnight, all day.
function parseDate(value, params) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, z] = m;
  if (!hh || /VALUE=DATE(;|$)/i.test(params)) return { t: new Date(+y, mo - 1, +d).getTime(), allDay: true };
  const t = z ? Date.UTC(+y, mo - 1, +d, +hh, +mi, +(ss || 0)) : new Date(+y, mo - 1, +d, +hh, +mi, +(ss || 0)).getTime();
  return { t, allDay: false };
}

// PT1H30M, P1D, -PT15M → minutes
function parseDuration(v) {
  const m = v.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const [, sign, w, d, h, mi, s] = m;
  return (sign === '-' ? -1 : 1) * ((+w || 0) * 10080 + (+d || 0) * 1440 + (+h || 0) * 60 + (+mi || 0) + (+s || 0) / 60);
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// Occurrence starts of a repeating event inside [from, to): DAILY, WEEKLY
// (with BYDAY), MONTHLY and YEARLY on the same date, with INTERVAL, COUNT,
// UNTIL. Anything rarer keeps its first occurrence only.
function expand(start, rule, from, to, max = 1000) {
  const r = Object.fromEntries(rule.split(';').map((p) => p.split('=')));
  const interval = Math.max(1, +r.INTERVAL || 1);
  const count = r.COUNT ? +r.COUNT : Infinity;
  const until = r.UNTIL ? parseDate(r.UNTIL, '')?.t ?? Infinity : Infinity;
  const out = [];
  const s = new Date(start);
  let n = 0;
  const push = (t) => { n++; if (t >= from && t < to) out.push(t); };
  const keep = (t) => t <= until && n < count && t < to && out.length < max;
  if (r.FREQ === 'WEEKLY') {
    const days = (r.BYDAY ? r.BYDAY.split(',').map((x) => WEEKDAYS.indexOf(x.slice(-2))) : [s.getDay()]).filter((x) => x >= 0);
    const week0 = new Date(s); week0.setDate(s.getDate() - ((s.getDay() + 6) % 7)); // Monday of the first week
    for (let w = 0; w < 5000; w++) {
      const base = new Date(week0); base.setDate(week0.getDate() + w * 7 * interval);
      if (base.getTime() > Math.min(until, to)) break;
      for (const wd of [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))) {
        const d = new Date(base); d.setDate(base.getDate() + ((wd + 6) % 7));
        d.setHours(s.getHours(), s.getMinutes(), s.getSeconds(), 0);
        const t = d.getTime();
        if (t < start) continue;
        if (!keep(t)) return out;
        push(t);
      }
    }
    return out;
  }
  const step = { DAILY: (d, k) => d.setDate(d.getDate() + k), MONTHLY: (d, k) => d.setMonth(d.getMonth() + k), YEARLY: (d, k) => d.setFullYear(d.getFullYear() + k) }[r.FREQ];
  if (!step) { push(start); return out; }
  for (let k = 0; k < 100000; k++) {
    const d = new Date(start); step(d, k * interval);
    const t = d.getTime();
    if (r.FREQ !== 'DAILY' && d.getDate() !== s.getDate()) continue; // the 31st in a short month
    if (!keep(t)) break;
    push(t);
  }
  return out;
}

// Busy events of an .ics file inside [from, to): [{ title, start, end, allDay }].
// Cancelled and "free" (transparent) events are left out.
export function parseICS(text, { from = Date.now() - 100 * DAY, to = Date.now() + 400 * DAY } = {}) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const raw = [];
  let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = { exdates: [] }; continue; }
    if (line === 'END:VEVENT') { if (ev) raw.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const [name, ...rest] = line.slice(0, i).split(';');
    const params = rest.join(';');
    const value = line.slice(i + 1);
    switch (name.toUpperCase()) {
      case 'SUMMARY': ev.title = unescape(value); break;
      case 'DTSTART': ev.start = parseDate(value, params); break;
      case 'DTEND': ev.end = parseDate(value, params); break;
      case 'DURATION': ev.duration = parseDuration(value); break;
      case 'RRULE': ev.rrule = value; break;
      case 'EXDATE': for (const v of value.split(',')) { const d = parseDate(v, params); if (d) ev.exdates.push(d.t); } break;
      case 'RECURRENCE-ID': ev.recurrenceId = parseDate(value, params)?.t; break;
      case 'UID': ev.uid = value; break;
      case 'STATUS': ev.status = value.toUpperCase(); break;
      case 'TRANSP': ev.transp = value.toUpperCase(); break;
      default:
    }
  }
  // A moved or edited occurrence (RECURRENCE-ID) replaces the one of its series.
  const moved = new Map();
  for (const e of raw) if (e.recurrenceId != null && e.uid) moved.set(`${e.uid}@${e.recurrenceId}`, true);
  const out = [];
  for (const e of raw) {
    if (!e.start || e.status === 'CANCELLED' || e.transp === 'TRANSPARENT') continue;
    const allDay = e.start.allDay;
    const len = e.end ? e.end.t - e.start.t : e.duration != null ? e.duration * MIN : allDay ? DAY : 0;
    const starts = e.rrule && e.recurrenceId == null ? expand(e.start.t, e.rrule, from - Math.max(len, 0), to) : [e.start.t];
    for (const t of starts) {
      if (e.exdates.includes(t) || (e.rrule && moved.has(`${e.uid}@${t}`))) continue;
      const end = t + Math.max(len, 0);
      if (end <= from && len > 0 || t >= to || (len === 0 && t < from)) continue;
      out.push({ title: e.title || 'Occupé', start: t, end: Math.max(end, t + (allDay ? DAY : 15 * MIN)), allDay });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
