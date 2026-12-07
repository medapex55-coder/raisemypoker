// Study's solver panel: solve a heads-up postflop street (river; turn with
// every river; flop with simplified turns) in Web Workers, show the progress, then the solution's
// quality. The worker keeps the solution; Study loads its nodes on demand
// through the provider registered in engine/solutions.js.
// Node-locking: on a solved node, fix the acting player's strategy (whole
// range or one hand), then solve again: the locked node is played exactly
// as set, the opponent and the rest of the tree adapt to it.
import { h, num, toast } from './dom.js';
import { replay, alive, stateKey, actionKey, actionLabel, actionRole, POS } from '../engine/game.js';
import { CLASSES } from '../engine/cards.js';
import { rangesOf } from '../engine/strategy.js';
import { addNodes, setProvider, dropUnder, solutionEpoch } from '../engine/solutions.js';
import { lockAt, setLock, clearLock, locksUnder, lockKeysUnder } from '../engine/locks.js';
import { getSettings } from '../store.js';

const fr = (x, d) => num(x, d).replace('.', ',');
// Solve settings per street. The river is solved in seconds; the turn deals
// every river and stops at its target or its time limit (the exploitability,
// a full best response, is measured every 20 s there). The flop plays its
// turns in a simplified way (one 2/3-pot bet and all-in) and checks the
// river down: only its flop nodes are kept, the turn is solved afterwards.
export const SETTINGS = {
  3: { name: 'la river', start: 'de la river', target: 0.3, maxIters: 1500, every: 25, time: 'quelques secondes' },
  2: { name: 'la turn', start: 'de la turn', target: 0.5, maxIters: 100000, every: 5, timeLimit: 180000, checkEvery: 20000, time: '1 à 3 minutes' },
  1: { name: 'le flop', start: 'du flop', target: 1, maxIters: 100000, every: 5, timeLimit: 240000, checkEvery: 30000, time: '2 à 4 minutes' },
};
const FROM = { 1: 'le flop', 2: 'la turn', 3: 'la river' };
let worker = null;
let job = null; // { id, key, street, iterations, exploitability, ms, locks }
let nextId = 1;
const waiting = new Map(); // request id -> { resolve, reject }
let rerender = () => {};
// The lock being edited: { key, scope: 'range' | 'hand', sel, mix: [% per action] }.
let draft = null;

// The state at the start of a street (right after its card), where a solve
// starts: the current street, or an earlier one (street).
function streetRoot(st, street = st.street) {
  let k = st.history.findIndex((e) => e.kind === 'deal' && e.street === street);
  if (k < 0) {
    k = st.history.length - 1;
    while (k >= 0 && st.history[k].kind !== 'deal') k--;
  }
  return replay(st.history.slice(0, k + 1), st.cfg);
}

const solvable = (st) => SETTINGS[st.street] && alive(st).length === 2;

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../engine/solver-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (waiting.has(m.id)) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.type === 'path') w.resolve(m.nodes); else w.reject(new Error(m.message));
      return;
    }
    if (!job || m.id !== job.id) return;
    if (m.type === 'progress') { Object.assign(job, { iterations: m.iterations, exploitability: m.exploitability, ms: m.ms }); rerender(); }
    else if (m.type === 'done') done(job, m);
    else { job.error = m.message; rerender(); }
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    for (const w of waiting.values()) w.reject(new Error('worker failed'));
    waiting.clear();
    worker = null;
    if (job) { job.error = e.message || 'démarrage du solver impossible'; rerender(); }
  };
  return worker;
}

// The solve is over: the worker holds the solution; register how to fetch it.
function done(j, m) {
  if (j.epoch !== solutionEpoch()) { j.error = 'tes chartes ont changé pendant le calcul, relance-le.'; rerender(); return; }
  const meta = { street: j.street, exploitability: m.exploitability, iterations: m.iterations, ms: m.ms, locks: j.locks };
  const inflight = new Map();
  const provider = {
    prefix: j.key, meta, missing: new Set(),
    fetch(key) {
      if (inflight.has(key)) return inflight.get(key);
      const id = nextId++;
      const p = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }))
        .then((nodes) => {
          if (!nodes.some((n) => n.key === key)) provider.missing.add(key);
          addNodes(nodes, meta, j.epoch);
        })
        .catch(() => { if (j.epoch === solutionEpoch()) setProvider(null); })
        .finally(() => inflight.delete(key));
      inflight.set(key, p);
      worker.postMessage({ type: 'path', id, solveId: j.id, key });
      return p;
    },
  };
  job = null;
  setProvider(provider);
  // Load the street's first node right away, then show it.
  provider.fetch(j.key).then(() => rerender());
}

function start(root) {
  const { name, start: _s, time, ...opts } = SETTINGS[root.street];
  setProvider(null); // the worker drops its previous solution
  const id = nextId++;
  const key = stateKey(root);
  const locks = locksUnder(key);
  dropUnder(key);
  job = { id, key, epoch: solutionEpoch(), street: root.street, iterations: 0, exploitability: null, ms: 0, locks: Object.keys(locks).length };
  getWorker().postMessage({ type: 'solve', id, root, ranges: rangesOf(root), locks, ...opts });
  rerender();
}

function stop() {
  worker?.terminate();
  worker = null;
  for (const w of waiting.values()) w.reject(new Error('stopped'));
  waiting.clear();
  job = null;
  setProvider(null);
  rerender();
}

const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;

// selected: the hand class picked in Study's grid (for a lock on one hand).
export function solverPanel(node, onChange, selected = null) {
  rerender = onChange;
  const st = node.st;
  if (st.street === 0) return null;
  const title = h('div.panel-title', 'Solver');
  if (job) {
    const ex = Number.isFinite(job.exploitability) ? ` · exploitabilité ${fr(job.exploitability, 2)} % du pot` : '';
    return h('section.panel.solver-panel', { 'aria-label': 'Solver', 'aria-busy': 'true' }, title,
      job.error ? h('p.small.neg', 'Le calcul a échoué : ' + job.error)
        : h('p.small', h('span.spinner.sm'), ` Calcul de l'équilibre${job.locks ? ` avec ${plural(job.locks, 'verrou')}` : ''}… ${job.iterations} itérations · ${Math.round(job.ms / 1000)} s${ex}`),
      job.key === stateKey(streetRoot(st, job.street)) ? null : h('p.small.muted', 'Calcul lancé sur un autre spot.'),
      h('button.btn.ghost.sm', { type: 'button', on: { click: stop } }, job.error ? 'Fermer' : 'Arrêter'));
  }
  if (node.solved) {
    const m = node.solved;
    return h('section.panel.solver-panel.solved', { 'aria-label': 'Solver' }, title,
      h('p.small', h('strong', `Stratégie résolue (CFR, depuis ${FROM[m.street]}).`), ' Équilibre calculé pour les ranges qui arrivent ici, issues de tes charts au preflop. Les EV affichées sont celles de la solution.'),
      m.street === 1 ? h('p.small.muted', 'Au flop, la suite est simplifiée pour tenir dans le navigateur : à la turn une seule taille (2/3 du pot) et le tapis, la river jouée jusqu\'à l\'abattage. Pour la turn exacte, résous-la une fois arrivé dessus.') : null,
      h('p.small.muted', `Exploitabilité ${fr(m.exploitability, 2)} % du pot · ${m.iterations} itérations · ${fr(m.ms / 1000, 1)} s${m.locks ? ` · ${plural(m.locks, 'verrou')}` : ''}`),
      lockEditor(node, streetRoot(st, m.street), selected));
  }
  if (!solvable(st)) {
    return h('section.panel.solver-panel', { 'aria-label': 'Solver' }, title,
      h('p.small.muted', 'Le solver travaille en heads-up : ce pot multiway reste sur le modèle RaiseMyPoker (approximation, pas un calcul d\'équilibre).'));
  }
  const root = streetRoot(st);
  const s = SETTINGS[root.street];
  const n = lockKeysUnder(stateKey(root)).length;
  return h('section.panel.solver-panel', { 'aria-label': 'Solver' }, title,
    h('p.small.muted', `Cette street suit le modèle RaiseMyPoker. Le solver calcule l'équilibre (CFR) depuis le début ${s.start}${root.street === 2 ? ', toutes les rivers comprises' : ''}, avec les ranges qui arrivent ici (tes charts au preflop) et les tailles de mise de l'arbre. Durée : ${s.time}.`),
    root.street === 1 ? h('p.small.muted', 'Au flop, la turn est jouée simplement (2/3 du pot ou tapis) et la river jusqu\'à l\'abattage : un arbre complet ne tiendrait pas dans le navigateur.') : null,
    h('p.small.muted', 'Une fois résolu, tu pourras verrouiller la stratégie d\'un joueur à un nœud (node-locking) et voir l\'autre s\'adapter.'),
    h('button.btn.primary.sm', { type: 'button', on: { click: () => start(root) } }, `Résoudre ${s.name}${n ? ` avec ${plural(n, 'verrou')}` : ''}`));
}

// ---------- node-locking ----------

// Overall mix (in %) of the actor's range, or of one hand class, at this node.
function mixOf(node, freqs, combos) {
  const w = node.ranges[node.actor];
  const tot = node.actions.map(() => 0);
  let s = 0;
  for (const i of combos) {
    if (!(w[i] > 0)) continue;
    s += w[i];
    for (let k = 0; k < tot.length; k++) tot[k] += w[i] * freqs[k][i];
  }
  return tot.map((x) => (s > 0 ? Math.round(x / s * 100) : 0));
}
const ALL = Array.from({ length: 1326 }, (_, i) => i);

function lockEditor(node, root, selected) {
  const st = node.st, key = stateKey(st), rootKey = stateKey(root);
  const units = getSettings().units;
  const lock = lockAt(key);
  const freqs = lock ? lock.freqs : node.freqs;
  const sc = draft?.key === key && draft.scope === 'hand' && selected != null ? 'hand' : 'range';
  const combos = sc === 'hand' ? CLASSES[selected].combos : ALL;
  if (!draft || draft.key !== key || draft.scope !== sc || (sc === 'hand' && draft.sel !== selected) || !draft.mix) {
    draft = { key, scope: sc, sel: selected, mix: mixOf(node, freqs, combos) };
  }
  const total = () => draft.mix.reduce((a, b) => a + b, 0);
  const pctOf = (k) => (total() > 0 ? `${Math.round(draft.mix[k] / total() * 100)} %` : '–');
  const others = lockKeysUnder(rootKey);
  const hand = selected != null ? CLASSES[selected].name : null;
  const scope = (s) => { draft = { key, scope: s }; rerender(); };

  const apply = () => {
    const t = total();
    if (!(t > 0)) { toast('Mets au moins une action au-dessus de 0 %'); return; }
    const out = node.actions.map((_, k) => Float32Array.from(freqs[k]));
    for (const i of combos) for (let k = 0; k < out.length; k++) out[k][i] = draft.mix[k] / t;
    setLock(key, node.actions.map(actionKey), out);
    toast(`Nœud verrouillé${sc === 'hand' ? ` pour ${hand}` : ''} : relance le calcul pour voir l'adaptation`);
    rerender();
  };
  const outputs = [];

  return h('div.lock-editor', { role: 'group', 'aria-label': 'Node-locking' },
    h('div.row.between', h('strong.small', `🔒 Node-locking · ${POS[node.actor]}`), lock ? h('span.pill', 'verrouillé') : null),
    h('p.small.muted', `Impose la stratégie de ${POS[node.actor]} ici. Le solver la jouera telle quelle et adaptera tout le reste : l'adversaire, et ${POS[node.actor]} aux autres nœuds.`),
    h('div.segmented', { role: 'group', 'aria-label': 'Portée du verrou' },
      h('button' + (sc === 'range' ? '.on' : ''), { type: 'button', on: { click: () => scope('range') } }, 'Toute la range'),
      h('button' + (sc === 'hand' ? '.on' : ''), { type: 'button', disabled: selected == null, title: selected == null ? 'Clique une main dans la grille' : null, on: { click: () => scope('hand') } }, hand ? `Main : ${hand}` : 'Une main')),
    selected == null ? h('p.small.muted', 'Pour une seule main, clique-la dans la grille.') : null,
    h('div.lock-rows', node.actions.map((a, k) => {
      const out = h('output.mono', pctOf(k));
      outputs.push(out);
      return h('div.lock-row',
        h('span.swatch', { style: { background: `var(--act-${actionRole(st, a)})` } }),
        h('span.lock-name', actionLabel(st, a, units)),
        h('input', {
          type: 'range', min: '0', max: '100', step: '1', value: String(draft.mix[k]), 'aria-label': `Fréquence ${actionLabel(st, a, units)}`,
          on: { input: (e) => { draft.mix[k] = +e.target.value; outputs.forEach((o, j) => { o.textContent = pctOf(j); }); } },
        }),
        out,
        h('button.btn.ghost.sm', { type: 'button', title: `Toujours ${actionLabel(st, a, units)}`, on: { click: () => { draft.mix = draft.mix.map((_, j) => (j === k ? 100 : 0)); rerender(); } } }, 'Toujours'));
    })),
    h('p.small.muted', 'Les curseurs sont ramenés à 100 % en tout.'),
    h('div.lock-buttons',
      h('button.btn.secondary.sm', { type: 'button', on: { click: apply } }, sc === 'hand' ? `Verrouiller ${hand}` : 'Verrouiller la range'),
      lock ? h('button.btn.ghost.sm', { type: 'button', on: { click: () => { clearLock(key); draft = null; rerender(); } } }, 'Déverrouiller') : null),
    others.length ? h('div.lock-list',
      h('p.small', h('strong', plural(others.length, 'nœud verrouillé')), ' dans ce calcul :'),
      h('ul', others.map((k) => h('li', h('span.mono.small', lineOf(k, rootKey)),
        h('button.btn.ghost.sm', { type: 'button', on: { click: () => { clearLock(k); rerender(); } } }, 'Retirer')))),
      h('button.btn.primary.sm', { type: 'button', on: { click: () => start(root) } }, `Re-résoudre ${SETTINGS[root.street].name} avec ${plural(others.length, 'verrou')}`))
      : null);
}

// A locked node's line after the solve's start, e.g. "BB:X · BTN:R4.1".
function lineOf(k, rootKey) {
  const rest = k.slice(rootKey.length).replace(/^\|/, '');
  return rest ? rest.split('|').join(' · ') : 'premier nœud';
}
