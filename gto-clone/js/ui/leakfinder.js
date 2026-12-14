import { h, mount, pct } from './dom.js';
import { StatTile, Segmented } from './components.js';
import { WinningsChart } from './chart.js';
import { getDecisions, getTournaments, getHandRecords, getScreenNames } from '../data/datastore.js';
import { hudTotals, results } from '../data/handstats.js';
import {
  analyzeDecisions, prepareSpots, verdict, SCEN, STACK_GROUPS, spotTitle, spotStory, keyMetric, sessionReview,
} from '../data/leaks.js';
import { loadVillains, readPlayer, rate, af, TYPES, MADE_TEXT, MADE_LEVEL, lineText, lineSentence } from '../data/villains.js';
import { spotTarget, trainingDecisions } from '../data/program.js';
import { prepareSpot, startProgram } from './practice.js';
import { playSessions } from '../data/playsessions.js';

const filter = { type: 'all', scen: 'all', group: 'all', show: 'all', minN: 1 };
const open = new Set();
let tab = 'spots';
let hudTab = 'preflop';
let root;

const ACT_ROLE = { fold: 'fold', call: 'call', raise: 'bet-m', allin: 'allin' };
const ACT_TEXT = { fold: 'fold', call: 'call', raise: 'raise', allin: 'tapis', check: 'check', limp: 'limp' };
const GRADE_TEXT = { best: 'Meilleur coup', correct: 'Correct', inaccuracy: 'Imprécision', wrong: 'Erreur', blunder: 'Grosse erreur' };
const VERDICT_TEXT = { weak: 'Point faible', strong: 'Point fort', ok: 'Correct', thin: 'Trop peu de mains' };
const fmt = (t) => (Number.isFinite(t) ? new Date(t).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–');
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

export async function renderLeaks(el) {
  root = el;
  villains = null; // read again: an import may have added hands
  const label = h('span', 'Analyse de tes mains…');
  mount(root, h('div.panel.loading', h('div.spinner'), label));
  await prepareSpots(trainingDecisions(), (x) => { label.textContent = `Analyse de tes mains… ${Math.round(x * 100)} %`; });
  if (root === el && el.isConnected) render(); // the page may have been left meanwhile
}

function render() {
  const tabs = Segmented('Vue Leakfinder', [{ value: 'spots', label: 'Mes spots' }, { value: 'stats', label: 'Stats' }, { value: 'live', label: 'Live action' }], tab, (v) => { tab = v; render(); });
  mount(root, h('div.leaks-page',
    h('div.row.between.wrap', h('h1', 'Leakfinder'), tabs),
    tab === 'live' ? liveView() : tab === 'stats' ? statsView() : spotsView()));
}

// ---------- Stats (HUD) ----------
// [lo, hi] = the zone counted as good (green); a little outside is yellow, further is red.
const HUD = {
  preflop: { label: 'Preflop', stats: [
    { k: 'VPIP', name: 'VPIP', lo: 21, hi: 27, why: 'Mains où tu mets de l\'argent volontairement (call ou relance) avant le flop.' },
    { k: 'PFR', name: 'PFR', lo: 16, hi: 22, why: 'Mains où tu relances avant le flop.' },
    { k: 'RFI', name: 'RFI', lo: 26, hi: 36, why: 'Quand tout le monde a foldé jusqu\'à toi (hors BB) : à quelle fréquence tu ouvres.' },
    { k: '3B', name: '3BET', lo: 7, hi: 11, why: 'Face à un open sans caller : à quelle fréquence tu relances (3-bet).' },
    { k: 'SQZ', name: 'SQUEEZE', lo: 6, hi: 11, why: 'Face à un open suivi d\'un ou plusieurs calls : à quelle fréquence tu relances.' },
    { k: '4B', name: '4BET', lo: 15, hi: 25, why: 'Face à un 3-bet : à quelle fréquence tu relances encore.' },
    { k: 'F3B', name: 'FOLD TO 3BET', lo: 40, hi: 55, why: 'Après ton open, face à un 3-bet : à quelle fréquence tu te couches.' },
  ] },
  postflop: { label: 'Postflop', stats: [
    { k: 'CB', name: 'CBET FLOP', lo: 50, hi: 70, why: 'Tu as relancé avant le flop : à quelle fréquence tu mises au flop (continuation bet).' },
    { k: 'FCB', name: 'FOLD TO CBET', lo: 35, hi: 50, why: 'Tu as payé avant le flop et le relanceur mise au flop : à quelle fréquence tu te couches.' },
    { k: 'WTSD', name: 'WTSD', lo: 25, hi: 32, why: 'Quand tu vois le flop, à quelle fréquence tu vas jusqu\'à l\'abattage.' },
    { k: 'WSD', name: 'W$SD', lo: 50, hi: 58, why: 'Quand tu vas à l\'abattage, à quelle fréquence tu gagnes de l\'argent.' },
    { k: 'WWSF', name: 'WWSF', lo: 44, hi: 52, why: 'Quand tu vois le flop, à quelle fréquence tu gagnes le pot (avec ou sans abattage).' },
    { k: 'AF', name: 'AF', lo: 2, hi: 3.5, ratio: true, why: 'Facteur d\'agression après le flop : (mises + relances) ÷ calls.' },
  ] },
  bvb: { label: 'BvB', stats: [
    { k: 'SBO', name: 'SB OPEN', lo: 35, hi: 55, why: 'Tout le monde a foldé jusqu\'à toi en SB : à quelle fréquence tu relances.' },
    { k: 'SBL', name: 'SB LIMP', lo: 10, hi: 40, why: 'Même situation : à quelle fréquence tu complètes (limp). Tes ranges SB en contiennent.' },
    { k: 'BBF_SB', name: 'BB FOLD VS SB', lo: 25, hi: 40, why: 'En BB, quand la SB ouvre : à quelle fréquence tu te couches.' },
    { k: 'BB3_SB', name: 'BB 3BET VS SB', lo: 12, hi: 20, why: 'En BB, quand la SB ouvre : à quelle fréquence tu relances.' },
  ] },
  threebet: { label: '3bet pot', stats: [
    { k: 'CB3', name: 'CBET 3BET POT', lo: 55, hi: 75, why: 'Tu as fait le 3-bet et il a été payé : à quelle fréquence tu mises au flop.' },
    { k: 'FCB3', name: 'FOLD TO CBET 3BP', lo: 30, hi: 45, why: 'Tu as payé un 3-bet et le relanceur mise au flop : à quelle fréquence tu te couches.' },
  ] },
  general: { label: 'Général', stats: [
    { k: 'ATS', name: 'STEAL', lo: 35, hi: 50, why: 'Ouverture depuis CO, BTN ou SB quand tout le monde a foldé (vol des blindes).' },
    { k: 'FBS', name: 'FOLD BB VS STEAL', lo: 30, hi: 45, why: 'En BB face à un vol (open CO, BTN ou SB) : à quelle fréquence tu te couches.' },
    { k: 'B3S', name: 'BB 3BET VS STEAL', lo: 10, hi: 16, why: 'En BB face à un vol : à quelle fréquence tu relances.' },
    { k: 'LIMP', name: 'LIMP', lo: 0, hi: 8, why: 'Quand tout le monde a foldé jusqu\'à toi : à quelle fréquence tu limpes au lieu d\'ouvrir.' },
  ] },
  graph: { label: 'Graphique', stats: [] },
};

function tone(def, v, opp) {
  if (!opp || Number.isNaN(v)) return 'none';
  if (v >= def.lo && v <= def.hi) return 'good';
  const margin = def.ratio ? 0.75 : Math.max(3, (def.hi - def.lo) / 2);
  return v >= def.lo - margin && v <= def.hi + margin ? 'near' : 'off';
}

function statsView() {
  const types = new Map(getTournaments().map((t) => [t.tid, t.type]));
  const recs = getHandRecords().filter((r) => filter.type === 'all' || types.get(r.t) === filter.type);
  if (!recs.length) {
    return h('div.empty-state',
      h('p.muted', 'Importe tes tournois avec leurs historiques de mains dans Mes données : Leakfinder calcule alors tes stats (VPIP, PFR, 3-bet…) et les compare à des zones cibles.'),
      h('a.btn.primary', { href: '#/data' }, 'Aller à Mes données'));
  }
  const tot = hudTotals(recs);
  const tabsEl = h('div.hud-tabs', { role: 'tablist', 'aria-label': 'Catégories de stats' },
    Object.entries(HUD).map(([id, g]) => h('button', { type: 'button', role: 'tab', 'aria-selected': id === hudTab ? 'true' : 'false', on: { click: () => { hudTab = id; render(); } } }, g.label.toUpperCase())));
  let body;
  if (hudTab === 'graph') body = WinningsChart(results(recs).curve);
  else {
    const r = results(recs);
    body = h('div.hud-grid',
      hudTab === 'general' ? [
        hudTile('MAINS', String(r.hands), 'none', 'Mains importées avec tes cartes.'),
        hudTile('BB/100', (r.bb100 >= 0 ? '+' : '') + r.bb100.toFixed(1).replace('.', ','), r.bb100 >= 0 ? 'good' : 'off', 'Big blinds gagnées pour 100 mains.'),
        hudTile('EV BB/100', (r.ev100 >= 0 ? '+' : '') + r.ev100.toFixed(1).replace('.', ','), r.ev100 >= 0 ? 'good' : 'off', 'Même chose, en remplaçant le résultat des tapis par ta part d\'équité.'),
      ] : null,
      HUD[hudTab].stats.map((d) => {
        const s = tot[d.k];
        if (d.ratio) {
          const v = tot.AF.value;
          return hudTile(d.name, Number.isFinite(v) ? v.toFixed(1).replace('.', ',') : v === Infinity ? '∞' : '–', tone(d, v, tot.AF.opp), d.why, `Cible ${d.lo}–${String(d.hi).replace(".", ",")}`, tot.AF.opp);
        }
        const v = s ? (s.hit / s.opp) * 100 : NaN;
        return hudTile(d.name, Number.isFinite(v) ? Math.round(v) : '–', tone(d, v, s?.opp >= 10 ? s.opp : 0), d.why, `Cible ${d.lo}–${d.hi} %`, s?.opp || 0);
      }));
  }
  return [
    h('p.muted', 'Tes statistiques calculées sur toutes les mains importées. Vert : dans la zone cible. Jaune : un peu en dehors. Rouge : loin de la cible. Gris : moins de 10 occasions, pas encore fiable.'),
    h('div.row.gap.wrap.filters', typeSelect()),
    lastSessions(types, getHandRecords().filter((r) => filter.type === 'all' || types.get(r.t) === filter.type)),
    h('section.hud', tabsEl, body),
  ];
}

function hudTile(name, value, t, why, target, opp) {
  return h('div.hud-stat', { title: why },
    h('div.name', name),
    h('div.val.' + t, value),
    target ? h('div.sub', `${target} · ${plural(opp, 'occasion', 'occasions')}`) : null,
    h('div.why', why));
}

function typeSelect() {
  return h('label.pick-field', 'Tournois', h('select', { on: { change: (e) => { filter.type = e.target.value; render(); } } },
    [['all', 'Tous'], ['vanilla', 'Vanilla'], ['ko', 'KO'], ['mystery', 'Mystery KO']].map(([v, l]) => h('option', { value: v, selected: filter.type === v }, l))));
}

// ---------- My spots ----------
function spotsView() {
  const koTypes = new Map(getTournaments().map((t) => [t.tid, t.type === 'ko' || t.type === 'mystery']));
  const all = getDecisions().map((d) => ({ ...d, ko: koTypes.get(d.t) }));
  if (!all.length) {
    return h('div.empty-state',
      h('p.muted', 'Importe d\'abord tes tournois (avec leurs historiques de mains) dans Mes données. Leakfinder compare ensuite chacune de tes décisions préflop à la stratégie de l\'Étude.'),
      h('a.btn.primary', { href: '#/data' }, 'Aller à Mes données'));
  }
  const types = new Map(getTournaments().map((t) => [t.tid, t.type]));
  const decisions = all.filter((d) => filter.type === 'all' || types.get(d.t) === filter.type);
  const { spots, covered, notCovered } = analyzeDecisions(decisions);
  const shown = spots
    .filter((s) => (filter.scen === 'all' || s.sc === filter.scen) && (filter.group === 'all' || s.group === filter.group) && s.n >= filter.minN)
    .filter((s) => filter.show === 'all' || verdict(s) === filter.show)
    .sort((a, b) => order(a) - order(b) || a.avg - b.avg || b.n - a.n);
  const tot = spots.reduce((a, s) => ({ n: a.n + s.n, score: a.score + s.score, m: a.m + s.mistakes }), { n: 0, score: 0, m: 0 });
  const weak = spots.filter((s) => verdict(s) === 'weak').sort((a, b) => a.avg - b.avg || b.n - a.n);
  const strong = spots.filter((s) => verdict(s) === 'strong').sort((a, b) => b.avg - a.avg || b.n - a.n);
  const sel = (label, key, opts) => h('label.pick-field', label, h('select', { on: { change: (e) => { filter[key] = e.target.value === 'all' || isNaN(+e.target.value) ? e.target.value : +e.target.value; render(); } } },
    opts.map(([v, l]) => h('option', { value: String(v), selected: filter[key] === v }, l))));

  return [
    h('p.muted', 'Chaque décision préflop de tes historiques est rejouée comme un spot de l\'Étude et comparée à ce que fait la stratégie avec les mêmes cartes. La « cible », c\'est la fréquence à laquelle la stratégie aurait joué ainsi avec exactement les mains que tu as reçues.'),
    h('div.stats-row.wide',
      StatTile('Décisions analysées', covered, notCovered ? `${notCovered} non couvertes (multiway, 4-bet à froid…)` : null),
      StatTile('Score', pct(tot.score / Math.max(1, tot.n), 0)),
      StatTile('Taux d\'erreur', pct(tot.m / Math.max(1, tot.n), 1)),
      StatTile('Points faibles', h('span.neg', weak.length)),
      StatTile('Points forts', h('span.pos', strong.length))),
    weak.length || strong.length ? h('div.coach-grid',
      h('section.panel.coach.coach-weak', h('div.panel-title', 'À corriger en premier'),
        weak.length ? weak.slice(0, 3).map(coachItem) : h('p.muted.small', 'Pas de point faible net pour l\'instant. Bon signe !')),
      h('section.panel.coach.coach-strong', h('div.panel-title', 'Ce que tu fais déjà bien'),
        strong.length ? strong.slice(0, 3).map(coachItem) : h('p.muted.small', 'Pas encore de point fort net : joue plus de mains.'))) : null,
    h('div.row.gap.wrap.filters',
      typeSelect(),
      sel('Spot', 'scen', [['all', 'Tous'], ...Object.entries(SCEN)]),
      sel('Stack', 'group', [['all', 'Tous'], ...STACK_GROUPS.map((g) => [g.id, g.id])]),
      sel('Afficher', 'show', [['all', 'Tout'], ['weak', 'Points faibles'], ['strong', 'Points forts']]),
      sel('Mains min.', 'minN', [[1, '1'], [3, '3'], [5, '5'], [10, '10']])),
    h('div.table-wrap', h('table.data.leaks',
      h('thead', h('tr', h('th', 'Spot'), h('th', 'Stack'), h('th', 'Mains'), h('th', 'Toi vs cible'), h('th', 'Verdict'), h('th', 'Score'))),
      h('tbody', shown.flatMap((s) => {
        const v = verdict(s);
        const m = keyMetric(s);
        const isOpen = open.has(s.key);
        const row = h('tr.spot-row.v-' + v, { tabindex: '0', 'aria-expanded': isOpen ? 'true' : 'false', on: { click: () => toggle(s.key), keydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) toggle(s.key); } } },
          h('td', h('strong', spotTitle(s)), h('div.small.muted', spotStory(s))),
          h('td.mono', s.group), h('td.mono', s.n),
          h('td', m ? meter(m) : '–'),
          h('td', h('div.row.gap', h('span.verdict.verdict-' + v, VERDICT_TEXT[v]), v === 'weak' ? studyButton(s) : null)),
          h('td.mono', pct(s.avg, 0)));
        return isOpen ? [row, h('tr.detail', h('td', { colspan: '6' }, spotDetail(s)))] : [row];
      })))),
    shown.length ? null : h('p.muted', 'Aucun spot ne correspond à ces filtres.'),
  ];
}

const order = (s) => ({ weak: 0, ok: 1, thin: 2, strong: 3 }[verdict(s)]);
function toggle(k) { open.has(k) ? open.delete(k) : open.add(k); render(); }

// « Défense : toi 28 % · cible 41 % — pas assez »
function metricLine(m) {
  return [h('strong', m.label + ' : '), 'toi ', h('strong.mono', pct(m.you, 0)), ' · cible ', h('strong.mono', pct(m.target, 0)), ' — ',
    h('span.' + (m.dir === 'ok' ? 'pos' : 'neg'), m.word + (m.dir === 'ok' ? '' : ` (${m.diff > 0 ? '+' : '−'}${Math.round(Math.abs(m.diff) * 100)} pts)`))];
}

function meter(m) {
  return h('div.meter-cell',
    h('div.small', metricLine(m)),
    h('div.meter', { role: 'img', 'aria-label': `${m.label} : toi ${pct(m.you, 0)}, cible ${pct(m.target, 0)}` },
      h('span.meter-you.' + m.dir, { style: { width: pct(m.you, 1) } }),
      h('span.meter-target', { style: { left: pct(m.target, 1) } })));
}

// « Étudier »: open this spot in Practice, ready to start.
function studyButton(s) {
  return h('button.btn.primary.sm', {
    type: 'button', title: `S'entraîner sur ${spotTitle(s)}`,
    on: { click: (e) => { e.stopPropagation(); prepareSpot(spotTarget(s)); location.hash = '#/practice'; } },
  }, 'Étudier');
}

function coachItem(s) {
  const m = keyMetric(s);
  return h('div.coach-item',
    h('div.row.between', h('strong', spotTitle(s)), h('span.small.muted', `${s.group} · ${plural(s.n, 'main', 'mains')}`)),
    m ? h('div.small', metricLine(m)) : null,
    m ? h('p.small.tip', m.tip) : null,
    verdict(s) === 'weak' ? h('div.row.end', studyButton(s)) : null);
}

function spotDetail(s) {
  const m = keyMetric(s);
  return h('div.spot-detail',
    m ? h('p.tip', m.tip) : null,
    h('div.row.gap.wrap',
      h('div', h('div.small.muted', 'Ce que tu as fait'), mix(s.you, s.n)),
      h('div', h('div.small.muted', 'Ce que fait la stratégie avec les mêmes mains'), mix(s.gto, s.n))),
    handList(s));
}

function mix(m, n) {
  return h('div.freq-mix', ['raise', 'allin', 'call', 'fold'].filter((a) => m[a] / n > 0.005).map((a) =>
    h('span', { style: { flexBasis: (m[a] / n) * 100 + '%', background: `var(--act-${ACT_ROLE[a]})` }, title: `${ACT_TEXT[a]} ${pct(m[a] / n, 0)}` }, m[a] / n >= 0.15 ? `${ACT_TEXT[a]} ${pct(m[a] / n, 0)}` : '')));
}

function handList(s) {
  return h('table.data.compact',
    h('thead', h('tr', h('th', ''), h('th', 'Main'), h('th', 'Cartes'), h('th', 'Toi'), h('th', 'Stratégie'), h('th', ''))),
    h('tbody', s.hands.slice(0, 60).map((x) => h('tr',
      h('td', h('span.grade-dot.grade-' + x.grade, { title: GRADE_TEXT[x.grade] })),
      h('td.mono', x.cls), h('td.mono', x.d.c), h('td', ACT_TEXT[x.d.a] || x.d.a),
      h('td.small', x.labels.map((l, i) => x.freqs[i] > 0.005 ? `${ACT_TEXT[l] || l} ${pct(x.freqs[i], 0)}` : null).filter(Boolean).join(' · ')),
      h('td', h('a.small', { href: x.link }, 'Ouvrir dans Étude'))))));
}

// ---------- Live action: the opponents ----------
// One profile per screen name the hero sat with: hands together, preflop and
// postflop stats, what the shown hands say, and how to play against them.
const live = { q: '', sort: 'hands', min: 1, type: 'all', open: null, limit: 40 };
let villains = null; // loaded once per visit of the page
let loading = null;

const VSTATS = {
  preflop: [
    { k: 'VPIP', name: 'VPIP', lo: 18, hi: 28, why: 'Mains où il met de l\'argent volontairement avant le flop (call ou relance).' },
    { k: 'PFR', name: 'Relance (PFR)', lo: 13, hi: 22, why: 'Mains où il relance avant le flop.' },
    { k: 'RFI', name: 'Ouverture', lo: 18, hi: 35, why: 'Quand tout le monde s\'est couché jusqu\'à lui : à quelle fréquence il ouvre en relançant.' },
    { k: 'LIMP', name: 'Limp', lo: 0, hi: 6, why: 'Quand personne n\'est entré : à quelle fréquence il paie juste la grosse blinde.' },
    { k: 'ATS', name: 'Vol de blindes', lo: 30, hi: 48, why: 'Depuis CO, BTN ou SB quand personne n\'est entré : à quelle fréquence il ouvre.' },
    { k: '3B', name: '3-bet', lo: 5, hi: 11, why: 'Face à une ouverture : à quelle fréquence il relance.' },
    { k: 'CC', name: 'Call d\'une relance', lo: 8, hi: 25, why: 'Face à une ouverture : à quelle fréquence il paie (blindes comprises).' },
    { k: 'F3B', name: 'Fold au 3-bet', lo: 40, hi: 60, why: 'Il a ouvert et on le 3-bet : à quelle fréquence il se couche.' },
    { k: '4B', name: '4-bet', lo: 10, hi: 25, why: 'Face à un 3-bet : à quelle fréquence il relance encore.' },
    { k: 'FBS', name: 'Fold BB au vol', lo: 35, hi: 60, why: 'De grosse blinde face à un vol (CO, BTN, SB) : à quelle fréquence il se couche.' },
  ],
  postflop: [
    { k: 'CB', name: 'C-bet flop', lo: 50, hi: 70, why: 'Il a relancé avant le flop : à quelle fréquence il mise au flop.' },
    { k: 'CB2', name: '2e barrel turn', lo: 40, hi: 60, why: 'Il a c-bet le flop et on l\'a payé : à quelle fréquence il mise encore au turn.' },
    { k: 'FCB', name: 'Fold au c-bet', lo: 35, hi: 55, why: 'Il a payé avant le flop et le relanceur mise au flop : à quelle fréquence il se couche.' },
    { k: 'RCB', name: 'Relance du c-bet', lo: 5, hi: 14, why: 'Face à un c-bet au flop : à quelle fréquence il relance.' },
    { k: 'FCB2', name: 'Fold au 2e barrel', lo: 35, hi: 55, why: 'Il a payé le c-bet flop, le relanceur mise encore au turn : à quelle fréquence il se couche.' },
    { k: 'DONK', name: 'Donk bet', lo: 0, hi: 8, why: 'Il n\'a pas relancé avant le flop mais mise au flop avant le relanceur.' },
    { k: 'XR', name: 'Check-raise', lo: 4, hi: 12, why: 'Il checke, quelqu\'un mise : à quelle fréquence il relance.' },
    { k: 'RB', name: 'Mise river', lo: 25, hi: 45, why: 'À la river, quand personne n\'a misé avant lui : à quelle fréquence il mise.' },
    { k: 'FRB', name: 'Fold à la river', lo: 35, hi: 55, why: 'Face à une mise à la river : à quelle fréquence il se couche. Bas = il paie tout.' },
    { k: 'WTSD', name: 'Va à l\'abattage', lo: 24, hi: 32, why: 'Quand il voit le flop, à quelle fréquence il va jusqu\'à l\'abattage.' },
    { k: 'WSD', name: 'Gagne à l\'abattage', lo: 48, hi: 56, why: 'Quand il va à l\'abattage, à quelle fréquence il gagne.' },
    { k: 'AF', name: 'Agressivité (AF)', lo: 1.8, hi: 3.5, ratio: true, why: 'Après le flop : (mises + relances) ÷ calls. Haut = agressif, bas = passif.' },
  ],
};
const MIN_OPP = 8; // below this, a rate is shown greyed out

function vstatTile(p, d) {
  let val, sub, tone, ok;
  if (d.ratio) {
    const v = af(p), n = p.ag + p.ca;
    ok = n >= 10;
    val = Number.isFinite(v) ? v.toFixed(1).replace('.', ',') : v === Infinity ? '∞' : '–';
    sub = n ? `${p.ag} mises / ${p.ca} calls` : 'pas de donnée';
    tone = !n ? 'none' : v >= d.lo && v <= d.hi ? 'good' : v >= d.lo * 0.7 && v <= d.hi * 1.3 ? 'near' : 'off';
  } else {
    const r = rate(p, d.k, MIN_OPP);
    ok = r.ok;
    const v = r.v * 100;
    val = r.opp ? Math.round(v) + ' %' : '–';
    sub = r.opp ? `${r.hit} sur ${r.opp}` : 'pas encore vu';
    const span = Math.max(4, (d.hi - d.lo) / 2);
    tone = !r.opp ? 'none' : v >= d.lo && v <= d.hi ? 'good' : v >= d.lo - span && v <= d.hi + span ? 'near' : 'off';
  }
  const word = tone === 'none' ? '' : tone === 'good' ? 'normal' : (d.ratio ? af(p) : rate(p, d.k).v * 100) > d.hi ? 'élevé' : 'bas';
  return h('div.hud-stat.vstat' + (ok ? '' : '.thin'), { title: d.why + (ok ? '' : ' Peu de données : à confirmer.') },
    h('div.name', d.name),
    h('div.val.' + (ok ? tone : 'none'), val),
    h('div.sub', sub + (word ? ` · ${word}` : '') + (ok || tone === 'none' ? '' : ' · peu de données')),
    h('div.why', d.why));
}

const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
const cardsEl = (s) => h('span.vcards', (s || '').match(/../g)?.map((c) => h('span.vc.suit-' + c[1], (c[0] === 'T' ? '10' : c[0]) + SUIT[c[1]])) || '–');
const STREETS = ['Préflop', 'Flop', 'Turn', 'River'];
function exampleText(s) {
  return [`${MADE_TEXT[s.m] || '?'} (`, cardsEl(s.c), ' sur ', cardsEl(s.b), `) : ${lineSentence(s.l) || s.l[0]}.`];
}

async function loadAll() {
  const tours = getTournaments();
  const list = await loadVillains(tours.map((t) => t.key), getScreenNames());
  for (const p of list) { const r = readPlayer(p); p.type = r.type; p.reads = r.reads; p.tips = r.tips; }
  return list;
}

function liveView() {
  if (!villains) {
    loading ||= loadAll().catch(() => []).then((v) => { villains = v; loading = null; if (tab === 'live' && root?.isConnected) render(); });
    return h('div.panel.loading', h('div.spinner'), h('span', 'Lecture des profils adverses…'));
  }
  if (!villains.length) {
    const stale = getTournaments().some((t) => t.handsCount);
    return h('div.empty-state',
      h('p.muted', stale
        ? 'Aucun profil adverse pour l\'instant. Tes tournois ont été importés avant cette fonction : dépose à nouveau tes historiques de mains dans Mes données (ou synchronise ta passerelle) et chaque adversaire aura son profil. Rien n\'est compté deux fois.'
        : 'Importe tes historiques de mains dans Mes données : chaque joueur que tu affrontes aura ici son profil (stats préflop et postflop, tendances, mains montrées).'),
      h('a.btn.primary', { href: '#/data' }, 'Aller à Mes données'));
  }
  const byType = (t) => villains.filter((p) => p.type === t).length;
  const listEl = h('div.v-list');
  const draw = () => mount(listEl, villainList());
  const search = h('input.v-search', { type: 'search', placeholder: 'Chercher un pseudo…', value: live.q, 'aria-label': 'Chercher un pseudo', on: { input: (e) => { live.q = e.target.value; live.limit = 40; draw(); } } });
  const sel = (label, key, opts) => h('label.small.v-ctl', label, ' ', h('select', { 'aria-label': label, on: { change: (e) => { live[key] = key === 'min' ? +e.target.value : e.target.value; live.limit = 40; draw(); } } },
    opts.map(([v, t]) => h('option', { value: v, selected: String(live[key]) === String(v) }, t))));
  const typeOpts = [['all', 'Tous les profils'], ...Object.entries(TYPES).filter(([k]) => byType(k)).map(([k, t]) => [k, `${t.label} (${byType(k)})`])];
  draw();
  return [
    h('p.muted', 'Le profil de chaque joueur que tu as affronté, tiré de tes historiques de mains importés : combien de mains vous avez jouées ensemble, ses stats avant et après le flop, ce que ses mains montrées révèlent, et comment le jouer. Clique sur un joueur pour ouvrir sa fiche.'),
    h('div.stats-row.wide',
      StatTile('Adversaires', villains.length),
      StatTile('Profils fiables (100+ mains)', villains.filter((p) => p.n >= 100).length),
      StatTile('Joueurs faibles', h('span.pos', byType('station') + byType('loosepassive') + byType('maniac')), 'stations, loose passifs, maniaques'),
      StatTile('Réguliers', byType('tag') + byType('lag'), 'TAG et LAG'),
      StatTile('Nits', byType('nit') + byType('tightpassive'), 'serrés')),
    h('div.row.wrap.v-controls', search,
      sel('Trier par', 'sort', [['hands', 'Mains jouées ensemble'], ['name', 'Pseudo (A→Z)'], ['vpip', 'VPIP'], ['hu', 'Pots en tête-à-tête'], ['recent', 'Vu récemment']]),
      sel('Profil', 'type', typeOpts),
      sel('Au moins', 'min', [[1, '1 main'], [20, '20 mains'], [50, '50 mains'], [100, '100 mains'], [300, '300 mains']])),
    listEl,
  ];
}

function villainList() {
  const q = live.q.trim().toLowerCase();
  const vp = (p) => { const r = rate(p, 'VPIP', 1); return r.opp ? r.v : -1; };
  const sorters = {
    hands: (a, b) => b.n - a.n,
    name: (a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }),
    vpip: (a, b) => vp(b) - vp(a),
    hu: (a, b) => b.hu - a.hu,
    recent: (a, b) => (b.last || '').localeCompare(a.last || ''),
  };
  const list = villains.filter((p) => p.n >= live.min && (live.type === 'all' || p.type === live.type) && (!q || p.name.toLowerCase().includes(q)))
    .sort((a, b) => sorters[live.sort](a, b) || b.n - a.n);
  if (!list.length) return h('p.muted', 'Aucun joueur ne correspond.');
  const cell = (p, k) => { const r = rate(p, k, 1); return r.opp ? h('td.mono' + (r.opp < MIN_OPP ? '.muted' : ''), Math.round(r.v * 100)) : h('td.mono.muted', '–'); };
  const toggle = (key) => { live.open = live.open === key ? null : key; mount(root.querySelector('.v-list'), villainList()); };
  const rows = [];
  for (const p of list.slice(0, live.limit)) {
    const t = TYPES[p.type];
    const isOpen = live.open === p.key;
    const a = af(p);
    rows.push(h('tr.v-row' + (isOpen ? '.open' : ''), { tabindex: '0', 'aria-expanded': isOpen ? 'true' : 'false', on: { click: () => toggle(p.key), keydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) toggle(p.key); } } },
      h('td', h('strong.v-name', p.name), h('span.pill.v-room', p.room)),
      h('td', h('span.status-pill.' + t.tone, t.label)),
      h('td.mono', p.n),
      cell(p, 'VPIP'), cell(p, 'PFR'), cell(p, '3B'),
      h('td.mono' + (p.ag + p.ca < 10 ? '.muted' : ''), Number.isFinite(a) ? a.toFixed(1).replace('.', ',') : a === Infinity ? '∞' : '–'),
      cell(p, 'WTSD'),
      h('td.small', p.reads[0]?.text || h('span.muted', p.n < 20 ? 'Pas encore assez de mains.' : 'Rien de marquant.'))));
    if (isOpen) rows.push(h('tr.v-detail-row', h('td', { colSpan: 9 }, villainCard(p))));
  }
  return [
    h('div.table-wrap.v-table', h('table.data.v-players',
      h('thead', h('tr', h('th', 'Pseudo'), h('th', 'Profil'), h('th', 'Mains'), h('th', { title: 'Mains jouées volontairement, en %' }, 'VPIP'), h('th', { title: 'Relance préflop, en %' }, 'PFR'), h('th', { title: '3-bet, en %' }, '3-bet'), h('th', { title: 'Agressivité après le flop' }, 'AF'), h('th', { title: 'Va à l\'abattage, en %' }, 'WTSD'), h('th', 'À retenir'))),
      h('tbody', rows))),
    list.length > live.limit ? h('div.row.end', h('button.btn.sm', { type: 'button', on: { click: () => { live.limit += 60; mount(root.querySelector('.v-list'), villainList()); } } }, `Voir plus (${list.length - live.limit} autres)`)) : null,
  ];
}

function villainCard(p) {
  const t = TYPES[p.type];
  const sd = p.sd.slice().sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  const toneIcon = { neg: '▲', pos: '●', info: '■' };
  return h('div.v-card',
    h('div.row.between.wrap',
      h('div',
        h('h2.v-title', p.name, h('span.status-pill.' + t.tone, t.label)),
        h('p.small.muted', t.desc)),
      h('div.v-facts.small',
        h('div', h('strong', plural(p.n, 'main', 'mains')), ` jouées ensemble · ${plural(p.tours, 'tournoi', 'tournois')}`),
        h('div', `${plural(p.hu, 'pot', 'pots')} en tête-à-tête après le préflop · `, h('strong.' + (p.net >= 0 ? 'pos' : 'neg'), `${p.net >= 0 ? '+' : ''}${p.net.toFixed(1).replace('.', ',')} bb pour toi`)),
        h('div', `${plural(p.sd.length, 'main montrée', 'mains montrées')} à l'abattage`),
        p.last ? h('div.muted', `Dernière rencontre : ${fmt(new Date(p.last).getTime())}`) : null)),
    p.n < 20 ? h('p.small.warn-note', 'Moins de 20 mains avec ce joueur : ses chiffres peuvent encore beaucoup bouger. Les stats grisées ont trop peu d\'occasions pour être fiables.') : null,
    h('div.v-cols',
      h('section.v-block',
        h('div.panel-title', 'Ce qu\'il faut retenir'),
        p.reads.length ? h('ul.v-reads', p.reads.map((r) => h('li.v-read.t-' + r.tone, h('span.v-ico', { 'aria-hidden': 'true' }, toneIcon[r.tone]), h('div', r.text, r.ex ? h('div.small.muted.v-ex', 'Ex : ', exampleText(r.ex)) : null))))
          : h('p.small.muted', 'Pas encore de tendance nette : il faut plus de mains ou d\'abattages.')),
      h('section.v-block',
        h('div.panel-title', 'Comment le jouer'),
        p.tips.length ? h('ul.v-tips', p.tips.map((x) => h('li.tip.small', x))) : h('p.small.muted', 'Joue ta stratégie normale en attendant d\'en savoir plus.'))),
    h('div.panel-title', 'Préflop'),
    h('div.hud-grid', VSTATS.preflop.map((d) => vstatTile(p, d))),
    h('div.panel-title', 'Après le flop'),
    h('div.hud-grid', VSTATS.postflop.map((d) => vstatTile(p, d))),
    h('p.small.muted', 'Vert = dans la norme d\'un joueur solide, jaune = un peu en dehors, rouge = très en dehors. Survole une stat pour son explication.'),
    h('div.panel-title', `Mains montrées à l'abattage (${sd.length})`),
    sd.length ? h('div.table-wrap', h('table.data.compact.v-sd',
      h('thead', h('tr', h('th', 'Date'), h('th', 'Ses cartes'), h('th', 'Board'), h('th', 'Sa main'), ...STREETS.map((s) => h('th', s)), h('th', 'Résultat'))),
      h('tbody', sd.map((s) => h('tr',
        h('td.mono.small', s.at ? fmt(new Date(s.at).getTime()) : '–'),
        h('td', cardsEl(s.c)), h('td', s.b ? cardsEl(s.b) : h('span.muted', '–')),
        h('td.small', h('span.v-made.lvl-' + (MADE_LEVEL[s.m] ?? 0), s.m ? MADE_TEXT[s.m] : 'Préflop')),
        h('td.small', s.l[0] || '–'), ...[1, 2, 3].map((k) => h('td.small', s.l[k] ? lineText(s.l[k]) : h('span.muted', '–'))),
        h('td.small' + (s.w ? '.pos' : '.neg'), s.w ? 'Gagné' : 'Perdu')))))) : h('p.small.muted', 'Il n\'a encore montré aucune main contre la table.'));
}

// ---------- Stats: the last 3 play sessions ----------
// Sessions as in My Data (tournaments started within 10 hours), each with its
// numbers and the spots it played badly, ready to train in one click.
function lastSessions(types, recs) {
  const tours = getTournaments().filter((t) => filter.type === 'all' || t.type === filter.type);
  const sessions = playSessions(tours, recs).filter((s) => s.start != null).slice(0, 3);
  if (!sessions.length) return null;
  const decisions = trainingDecisions();
  return h('section.panel.last-sessions', h('div.panel-title', `Tes ${sessions.length > 1 ? sessions.length + ' dernières sessions' : 'dernière session'}`),
    h('div.coach-grid', sessions.map((s) => {
      const tids = new Set(s.tours.map((t) => t.tid));
      const r = results(recs.filter((x) => tids.has(x.t)));
      const hud = hudTotals(recs.filter((x) => tids.has(x.t)));
      const rate = (k) => (hud[k]?.opp ? Math.round((hud[k].hit / hud[k].opp) * 100) + ' %' : '–');
      const { n, score, mistakes, toWork } = sessionReview(decisions.filter((d) => tids.has(d.t)));
      return h('div.coach.session-card',
        h('div.row.between', h('strong', fmt(s.start)), h('span.small.muted', plural(s.tours.length, 'tournoi', 'tournois'))),
        h('div.small', `${plural(r.hands, 'main', 'mains')} · ${(r.bb100 >= 0 ? '+' : '') + r.bb100.toFixed(1).replace('.', ',')} bb/100 · VPIP ${rate('VPIP')} · PFR ${rate('PFR')} · 3-bet ${rate('3B')}`),
        h('div.small', n ? `${plural(n, 'décision analysée', 'décisions analysées')} · score ${pct(score, 0)} · ${plural(mistakes, 'erreur', 'erreurs')}` : 'Aucune décision préflop analysée.'),
        h('div.panel-title', 'Spots à travailler'),
        toWork.length ? h('ul.small.session-spots', toWork.map((sp) => h('li', h('strong', `${spotTitle(sp)} · ${sp.group}`), ` · ${plural(sp.mistakes, 'erreur', 'erreurs')} sur ${plural(sp.n, 'main', 'mains')}`)))
          : h('p.small.muted', 'Rien à corriger sur cette session.'),
        toWork.length ? h('div.row.end', h('button.btn.primary.sm', {
          type: 'button', title: 'S\'entraîner sur ces spots, 10 mains chacun',
          on: { click: () => { startProgram({ slotId: null, spots: toWork.map(spotTarget), random: false }); location.hash = '#/practice'; } },
        }, 'Étudier')) : null);
    })));
}
