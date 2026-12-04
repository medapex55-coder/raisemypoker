// Arbre décisionnel: reads the current Étude node and says, street by street,
// which range the board favours and why, what to value, what to bluff, what
// to check or call and what to fold, with how many combos of each.
import { h } from './dom.js';
import { PlayingCard as _pc } from './components.js';
import { CLASSES, CLASS_OF_COMBO, COMBOS, RANKS, SUIT_SYM, SUITS, deadMask } from '../engine/cards.js';
import { MADE, catFr, classify, evalHand } from '../engine/evaluator.js';
import { weightedMean } from '../engine/equity.js';
import {
  POS, STREETS, replay, actionRole, actionLabel, actionKey, pot, toCallOf, isIP, opponentOf, alive, remaining,
} from '../engine/game.js';
import { analyze } from '../engine/strategy.js';

const dec = (x, d = 0) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : '–');
const pc = (x, d = 0) => dec(x * 100, d) + ' %';
const isAggr = (a) => a.type === 'bet' || a.type === 'raise' || a.type === 'allin';
const STRONG = MADE.indexOf('Two pair'); // two pair and better
const NUTTY = MADE.indexOf('Set'); // sets, straights, flushes and better

// ---------- hand groups ----------
// Postflop: the made hand, or the draw when there is no pair. Preflop: families of classes.
function postGroup(inf) {
  const m = MADE.indexOf(inf.made);
  if (m <= MADE.indexOf('Weak pair')) return catFr(inf.made) + (inf.draw && m > STRONG ? ' + tirage' : '');
  if (inf.draw) return catFr(inf.draw);
  return catFr(inf.made);
}

function preGroup(c) {
  const A = 12, T = 8;
  if (c.pair) return c.hi >= 10 ? 'Paires premium (QQ+)' : c.hi >= 5 ? 'Paires moyennes (77–JJ)' : 'Petites paires (22–66)';
  if (c.hi === A && c.lo >= 10) return 'AK / AQ';
  if (c.hi === A) return c.suited ? 'As suited (A2s–AJs)' : 'As offsuit (A2o–AJo)';
  if (c.lo >= T) return c.suited ? 'Broadways suited' : 'Broadways offsuit';
  if (c.suited && c.hi - c.lo <= 2) return 'Suited connectors / gappers';
  if (c.suited) return c.hi >= 10 ? 'Kx / Qx suited' : 'Autres suited';
  return c.hi >= 10 ? 'Kx / Qx offsuit' : 'Offsuit faibles';
}

// ---------- board texture ----------
function texture(board) {
  const ranks = board.map((c) => c >> 2).sort((a, b) => b - a);
  const suits = [0, 0, 0, 0];
  board.forEach((c) => suits[c & 3]++);
  const maxSuit = Math.max(...suits);
  const flushSuit = suits.indexOf(maxSuit);
  const paired = new Set(ranks).size < ranks.length;
  const conn = connMax(ranks);
  const high = ranks[0];
  const tags = [];
  if (maxSuit >= 3) tags.push(maxSuit === board.length ? 'monocolore' : `${maxSuit} cartes ${SUIT_SYM[SUITS[flushSuit]]}`);
  else if (maxSuit === 2 && board.length <= 4) tags.push('tirage couleur possible');
  else tags.push('arc-en-ciel');
  if (paired) tags.push('pairé');
  if (conn >= 3) tags.push('connecté');
  tags.push(high >= 11 ? 'haute carte ' + RANKS[high] : high >= 8 ? 'board moyen' : 'board bas');
  const wet = maxSuit >= 2 || conn >= 3;
  tags.push(wet ? 'dynamique' : 'statique');
  return { ranks, suits, maxSuit, flushSuit, paired, conn, high, wet, tags };
}

// ---------- range reading ----------
// Per player: equity, share of strong hands (two pair+) and of nutted hands (set+).
function rangeStats(node, p, eq) {
  const w = node.ranges[p];
  let tot = 0, strong = 0, nut = 0;
  for (let i = 0; i < 1326; i++) {
    if (!(w[i] > 0)) continue;
    const [a, b] = COMBOS[i];
    if (node.dead[a] || node.dead[b]) continue;
    tot += w[i];
    if (node.st.street === 0) {
      const c = CLASSES[CLASS_OF_COMBO[i]];
      if (c && ((c.pair && c.hi >= 9) || (c.hi === 12 && c.lo >= 11))) nut += w[i]; // JJ+, AK
      if (c && ((c.pair && c.hi >= 6) || (c.hi === 12 && c.lo >= 9) || (c.hi === 11 && c.lo === 10 && c.suited))) strong += w[i];
    } else {
      const m = MADE.indexOf(classify(a, b, node.st.board).made);
      if (m <= STRONG) strong += w[i];
      if (m <= NUTTY) nut += w[i];
    }
  }
  return { combos: tot, eq: eq ? weightedMean(eq, w) : NaN, strong: tot ? strong / tot : 0, nut: tot ? nut / tot : 0 };
}

// ---------- strategy reading ----------
// Every live combo of the actor: which group, its equity and what it does.
function strategyGroups(node) {
  const st = node.st, p = node.actor;
  const w = node.ranges[p];
  const eq = node.equity(p);
  const facing = toCallOf(st, p) > 0;
  const valueEq = st.street === 0 ? 0.55 : facing ? 0.62 : 0.58;
  const groups = new Map();
  const out = { valueC: 0, bluffC: 0, passC: 0, foldC: 0, total: 0 };
  const clsOf = st.street === 0 ? new Array(1326) : null;
  if (clsOf) CLASSES.forEach((c) => c.combos.forEach((i) => { clsOf[i] = c; }));
  for (let i = 0; i < 1326; i++) {
    if (!(w[i] > 0)) continue;
    const [a, b] = COMBOS[i];
    if (node.dead[a] || node.dead[b]) continue;
    const inf = clsOf ? null : node.info?.[i] || classify(a, b, st.board);
    const key = clsOf ? preGroup(clsOf[i]) : postGroup(inf);
    let g = groups.get(key);
    if (!g) { g = { key, w: 0, value: 0, bluff: 0, pass: 0, fold: 0, eqW: 0, hands: { value: new Map(), bluff: new Map(), pass: new Map(), fold: new Map() } }; groups.set(key, g); }
    let ag = 0, pa = 0, fo = 0;
    node.actions.forEach((act, k) => {
      const f = node.freqs[k][i];
      if (isAggr(act)) ag += f; else if (act.type === 'fold') fo += f; else pa += f;
    });
    const e = eq[i];
    // Before the river a hand with no pair that bets is a semi-bluff, whatever its equity.
    const noPair = inf && MADE.indexOf(inf.made) > MADE.indexOf('Weak pair');
    const isValue = e >= valueEq && !(noPair && st.street < 3);
    g.w += w[i];
    g.eqW += (Number.isFinite(e) ? e : 0) * w[i];
    g.value += w[i] * (isValue ? ag : 0);
    g.bluff += w[i] * (isValue ? 0 : ag);
    g.pass += w[i] * pa;
    g.fold += w[i] * fo;
    if (clsOf) {
      const n = clsOf[i].name, add = (m, x) => m.set(n, (m.get(n) || 0) + w[i] * x);
      add(g.hands[isValue ? 'value' : 'bluff'], ag); add(g.hands.pass, pa); add(g.hands.fold, fo);
    }
    out.total += w[i];
  }
  for (const g of groups.values()) {
    g.eq = g.w ? g.eqW / g.w : NaN;
    out.valueC += g.value; out.bluffC += g.bluff; out.passC += g.pass; out.foldC += g.fold;
  }
  out.groups = [...groups.values()].filter((g) => g.w > 0.05);
  return out;
}

// The bet or raise the strategy uses most (for the bluff-to-value target).
function mainSize(node) {
  const w = node.ranges[node.actor];
  let best = null, bestW = 0;
  node.actions.forEach((a, k) => {
    if (!isAggr(a)) return;
    let s = 0;
    for (let i = 0; i < 1326; i++) if (w[i] > 0) s += w[i] * node.freqs[k][i];
    if (s > bestW) { bestW = s; best = a; }
  });
  return best;
}

// ---------- next cards ----------
// Hand strength now (share of the other range beaten on this exact board), averaged on the range.
function rangeHS(heroW, villW, board) {
  const dead = deadMask(board);
  const vals = new Int32Array(1326).fill(-1);
  for (let i = 0; i < 1326; i++) {
    const [a, b] = COMBOS[i];
    if (dead[a] || dead[b] || !(heroW[i] > 0 || villW[i] > 0)) continue;
    vals[i] = evalHand(a, b, board);
  }
  const vill = [];
  for (let i = 0; i < 1326; i++) if (vals[i] >= 0 && villW[i] > 0) vill.push(i);
  vill.sort((x, y) => vals[x] - vals[y]);
  const sv = vill.map((i) => vals[i]);
  const pre = [0];
  vill.forEach((i, k) => pre.push(pre[k] + villW[i]));
  const T = pre[pre.length - 1];
  const bound = (v, strict) => { let lo = 0, hi = sv.length; while (lo < hi) { const m = (lo + hi) >> 1; if (strict ? sv[m] < v : sv[m] <= v) lo = m + 1; else hi = m; } return lo; };
  let s = 0, n = 0;
  for (let i = 0; i < 1326; i++) {
    if (vals[i] < 0 || !(heroW[i] > 0)) continue;
    const below = pre[bound(vals[i], true)], upto = pre[bound(vals[i], false)];
    s += heroW[i] * (below + (upto - below) / 2) / T;
    n += heroW[i];
  }
  return n ? s / n : NaN;
}

const nextCache = new Map();
function nextCards(node, hero, vill) {
  const key = node.key + '|' + hero + '>' + vill;
  if (nextCache.has(key)) return nextCache.get(key);
  const board = node.st.board;
  const hw = node.ranges[hero], vw = node.ranges[vill];
  const now = rangeHS(hw, vw, board);
  const tx = texture(board);
  const groups = new Map();
  for (let c = 0; c < 52; c++) {
    if (board.includes(c)) continue;
    const r = c >> 2, s = c & 3;
    const flush = tx.suits[s] >= 2 && tx.maxSuit === tx.suits[s] && tx.suits[s] + 1 >= 3;
    const gk = flush ? 100 + s : r;
    const nb = [...board, c];
    const hs = rangeHS(hw, vw, nb);
    let g = groups.get(gk);
    if (!g) { g = { r, flush, suit: s, sum: 0, n: 0 }; groups.set(gk, g); }
    g.sum += hs - now; g.n++;
  }
  const list = [...groups.values()].map((g) => {
    const d = g.sum / g.n;
    const why = g.flush ? (tx.maxSuit >= 3 ? '4e carte à la couleur' : 'complète la couleur')
      : tx.ranks.includes(g.r) ? 'paire le board'
        : g.r > tx.high ? 'overcard'
          : connects(tx, g.r) ? 'connecte les quintes' : 'brique';
    return { ...g, d, why, label: g.flush ? 'Tout ' + SUIT_SYM[SUITS[g.suit]] : RANKS[g.r] };
  });
  list.sort((a, b) => b.d - a.d);
  const res = { now, good: list.filter((x) => x.d > 0.015).slice(0, 5), bad: list.filter((x) => x.d < -0.015).slice(-5).reverse() };
  nextCache.set(key, res);
  if (nextCache.size > 60) nextCache.delete(nextCache.keys().next().value);
  return res;
}

// Most distinct ranks inside one 5-rank window (3 = a straight needs only two
// hole cards). Bit 0 is the ace played low, bit r + 1 the rank r.
function connMax(ranks) {
  let mask = 0;
  ranks.forEach((r) => { mask |= 1 << (r + 1); if (r === 12) mask |= 1; });
  let best = 0;
  for (let lo = 0; lo <= 9; lo++) {
    let n = 0;
    for (let k = lo; k < lo + 5; k++) if (mask & (1 << k)) n++;
    best = Math.max(best, n);
  }
  return best;
}

// The card puts more ranks in one straight window than before (and at least 3).
const connects = (tx, r) => { const n = connMax([...new Set([...tx.ranks, r])]); return n >= 3 && n > tx.conn; };

// ---------- reasons ----------
function reasons(node, hero, vill, hs, vs, tx) {
  const st = node.st;
  const out = []; // { s: +1 favours hero / -1 favours villain / 0 neutral, t }
  const H = POS[hero], V = vill >= 0 ? POS[vill] : 'les autres';
  if (Number.isFinite(hs.eq) && vill >= 0) {
    const d = hs.eq - 0.5;
    out.push({ s: Math.abs(d) < 0.03 ? 0 : Math.sign(d), t: Math.abs(d) < 0.03 ? `Équités proches (${pc(hs.eq)}) : personne n'a d'avantage de range net.` : `Avantage de range ${d > 0 ? H : V} : ${H} a ${pc(hs.eq)} d'équité contre la range de ${V}.` });
  }
  if (vs) {
    const dn = hs.nut - vs.nut;
    const nutName = st.street === 0 ? 'mains premium (JJ+, AK)' : 'mains très fortes (set et mieux)';
    if (Math.abs(dn) >= 0.015) out.push({ s: Math.sign(dn), t: `Avantage au nuts ${dn > 0 ? H : V} : ${pc(hs.nut, 1)} de ${nutName} chez ${H} contre ${pc(vs.nut, 1)} chez ${V}.` });
    const ds = hs.strong - vs.strong;
    if (Math.abs(ds) >= 0.03) out.push({ s: Math.sign(ds), t: `${ds > 0 ? H : V} a plus de mains fortes (${st.street === 0 ? '77+, ATo+, KQs' : 'double paire et mieux'}) : ${pc(Math.max(hs.strong, vs.strong))} contre ${pc(Math.min(hs.strong, vs.strong))}.` });
  }
  if (st.street > 0 && tx) {
    if (tx.maxSuit === st.board.length && st.board.length === 3) out.push({ s: 0, t: 'Board monocolore : une paire sans carte de la couleur perd beaucoup de valeur, les couleurs faites et les gros tirages font la loi. On mise petit ou on check plus souvent.' });
    else if (tx.maxSuit >= 3) out.push({ s: 0, t: 'Trois cartes de la même couleur : la couleur est possible, les mains moyennes deviennent des bluff-catchers.' });
    if (tx.paired) out.push({ s: 0, t: 'Board pairé : peu de mains touchent, les brelans sont rares. Avantage à celui qui a la range la plus haute : des petites mises fréquentes.' });
    if (tx.conn >= 3 && tx.high <= 9) out.push({ s: 0, t: 'Board bas et connecté : il touche les petites paires, les suited connectors et les doubles paires, souvent plus présents dans la range qui défend.' });
    if (tx.high >= 11 && !tx.wet) out.push({ s: 0, t: `Board sec à ${RANKS[tx.high]} haut : il favorise la range qui a ouvert ou relancé (plus de ${RANKS[tx.high]}x forts). Peu de tirages : on peut miser petit avec toute la range.` });
  }
  const ip = isIP(st, hero);
  if (st.street === 0) out.push({ s: ip ? 1 : -1, t: ip ? `${H} jouera en position après le flop : il peut jouer plus de mains, même spéculatives.` : `${H} jouera hors de position après le flop : les mains dominées et les offsuit faibles se jouent mal, on resserre.` });
  else out.push({ s: ip ? 1 : -1, t: ip ? `${H} joue en position : il voit l'action de ${V} avant de décider et réalise mieux son équité.` : `${H} joue hors de position : il réalise moins bien son équité, on check plus et on garde des mains fortes dans le check.` });
  if (st.street > 0) {
    const aggr = st.prevAggr;
    if (aggr === hero) out.push({ s: 1, t: `${H} a l'initiative (dernier relanceur) : sa range est perçue plus forte, la mise de continuation est crédible.` });
    else if (aggr >= 0 && aggr === vill) out.push({ s: -1, t: `${V} a l'initiative : à ${H} de décider s'il donne la main (check) ou s'il prend le lead (donk bet).` });
  }
  const P = pot(st);
  const eff = Math.min(...alive(st).map((x) => remaining(st, x)));
  const spr = eff / P;
  if (st.street > 0) {
    if (spr < 2) out.push({ s: 0, t: `SPR ${dec(spr, 1)} : une top paire suffit pour mettre tapis, on n'a pas de place pour bluffer puis lâcher.` });
    else if (spr > 8) out.push({ s: 0, t: `SPR ${dec(spr, 1)} : beaucoup de jetons derrière, une paire seule joue petit pot, les tapis sont pour les mains très fortes.` });
  } else if (eff <= 25) out.push({ s: 0, t: `${dec(eff)}bb effectifs : la relance devient souvent tapis ou fold, les mains jouables à plat ont moins de valeur.` });
  if (alive(st).length > 2 && (st.street > 0 || st.raiseLevel > 0)) out.push({ s: -1, t: `Coup à ${alive(st).length} : il faut une main plus forte pour miser, les bluffs passent beaucoup moins.` });
  return out;
}

// ---------- verdict ----------
function verdict(node, sg) {
  const st = node.st, p = node.actor;
  const call = toCallOf(st, p);
  const P = pot(st);
  const tot = sg.total || 1;
  const ag = (sg.valueC + sg.bluffC) / tot, pa = sg.passC / tot, fo = sg.foldC / tot;
  const size = mainSize(node);
  const sizeTxt = size ? actionLabel(st, size) + (st.street > 0 && size.frac ? ` (${Math.round(size.frac * 100)} % du pot)` : '') : '';
  if (st.street === 0) {
    if (st.raiseLevel === 0 && !st.limpers.length) return { tone: ag > 0.35 ? 'go' : 'mix', title: `Open ${pc(ag)} de la range${sizeTxt ? ' · ' + sizeTxt : ''}`, sub: `${POS[p]} ouvre ${pc(ag)} des mains, limp ${pc(pa)}, fold ${pc(fo)}.` };
    return { tone: fo > 0.6 ? 'stop' : 'mix', title: `Relance ${pc(ag)} · call ${pc(pa)} · fold ${pc(fo)}`, sub: `Face à ${dec(call, 1)}bb, la cote est de ${pc(call / (P + call))} : il faut au moins cette équité pour payer, plus en position défavorable.` };
  }
  if (call === 0) {
    if (ag >= 0.65) return { tone: 'go', title: `Range bet${sizeTxt ? ' · ' + sizeTxt : ''}`, sub: `On mise ${pc(ag)} de la range : l'avantage de range permet de miser presque tout, petit.` };
    if (ag >= 0.35) return { tone: 'mix', title: `Mix : mise ${pc(ag)} · check ${pc(pa)}`, sub: `Mise polarisée${sizeTxt ? ' (' + sizeTxt + ')' : ''} : ${st.street === 3 ? 'la value et des mains sans showdown (bluffs) misent' : 'la value et les meilleurs tirages misent'}, les mains moyennes checkent pour contrôler le pot.` };
    return { tone: 'stop', title: `Check majoritaire (${pc(pa)})`, sub: `On ne mise que ${pc(ag)} de la range : le board ne te favorise pas assez pour miser large.` };
  }
  const before = P - call; // pot before the bet faced
  const mdf = before / P;
  const cont = ag + pa;
  return {
    tone: cont >= mdf - 0.05 ? 'mix' : 'stop',
    title: `Continue ${pc(cont)} · fold ${pc(fo)}`,
    sub: `Face à ${dec(call, 1)}bb dans ${dec(before, 1)}bb, la MDF est de ${pc(mdf)} (part de range à défendre pour que ${POS[opponentOf(st, p)] || 'l\'adversaire'} ne profite pas en bluffant n'importe quoi). Cote : ${pc(call / (P + call))} d'équité pour payer.`,
  };
}

// ---------- path (street by street) ----------
function pathView(node) {
  const st = node.st;
  const steps = [];
  let s = replay([], st.cfg);
  st.history.forEach((e, k) => {
    if (e.kind === 'deal') { steps.push({ deal: e }); s = replay(st.history.slice(0, k + 1), st.cfg); return; }
    const visible = e.act.type !== 'fold' || s.street > 0 || s.raiseLevel > 0;
    if (visible) {
      const parent = analyze(s);
      const ai = parent.actions.findIndex((a) => actionKey(a) === actionKey(e.act));
      let f = NaN;
      if (ai >= 0 && parent.freqs) {
        const w = parent.ranges[e.p];
        let a = 0, t = 0;
        for (let i = 0; i < 1326; i++) if (w[i] > 0) { t += w[i]; a += w[i] * parent.freqs[ai][i]; }
        f = t ? a / t : NaN;
      }
      steps.push({ p: e.p, label: actionLabel(s, e.act), role: actionRole(s, e.act), f });
    }
    s = replay(st.history.slice(0, k + 1), st.cfg);
  });
  const rows = [];
  let cur = { street: 'Préflop', items: [] };
  for (const x of steps) {
    if (x.deal) { rows.push(cur); cur = { street: STREETS[x.deal.street], cards: x.deal.cards, items: [] }; continue; }
    cur.items.push(x);
  }
  rows.push(cur);
  rows[rows.length - 1].items.push({ p: node.actor, now: true });
  return h('ol.dt-path', rows.map((r) => h('li',
    h('span.dt-street', r.street), r.cards ? h('span.cards', r.cards.map((c) => _pc(c, 'xs'))) : null,
    h('span.dt-acts', r.items.map((x, k) => h('span.dt-act' + (x.now ? '.now' : ''),
      k ? '→ ' : '', h('strong', POS[x.p]), ' ',
      x.now ? '?' : h('span', { style: { color: `var(--act-${x.role})` } }, x.label),
      !x.now && Number.isFinite(x.f) ? h('span.muted', ` ${pc(x.f)}`) : null))))));
}

// ---------- panel ----------
function bar(label, a, b, A, B, fmt = pc) {
  const t = a + b || 1;
  return h('div.dt-bar',
    h('div.row.between.small', h('span', h('strong', A), ' ', fmt(a)), h('span.muted', label), h('span', fmt(b), ' ', h('strong', B))),
    h('div.dt-track', h('span.dt-h', { style: { width: (a / t) * 100 + '%' } }), h('span.dt-v')));
}

function groupList(title, cls, rows, field, sum, total, hint) {
  if (!rows.length) return null;
  return h('div.dt-block.' + cls,
    h('div.dt-block-head', h('span', title), h('span.mono', `${dec(sum, 0)} combos · ${pc(sum / total)}`)),
    hint ? h('p.small.muted', hint) : null,
    h('ul.dt-groups', rows.map((g) => h('li',
      h('span.grow', g.key, g.top ? h('span.muted.small', ' · ' + g.top) : null),
      h('span.mono.small', pc(g[field] / g.w)),
      h('span.mono.small.muted', dec(g[field], g[field] < 9.95 ? 1 : 0) + ' c')))));
}

export function decisionTree(node) {
  const st = node.st, hero = node.actor;
  if (!node.freqs) return null;
  const vill = opponentOf(st, hero);
  const tx = st.street > 0 ? texture(st.board) : null;
  const heq = node.equity(hero);
  const hs = rangeStats(node, hero, heq);
  const vs = vill >= 0 ? rangeStats(node, vill, node.equity(vill)) : null;
  const sg = strategyGroups(node);
  const v = verdict(node, sg);
  const why = reasons(node, hero, vill, hs, vs, tx);
  const call = toCallOf(st, hero);
  const T = sg.total || 1;
  const pick = (field, min) => sg.groups.filter((g) => (g[field] / g.w >= min && g[field] >= 0.5) || (g[field] >= 3 && g[field] / g.w >= min / 2))
    .sort((a, b) => b[field] - a[field]).slice(0, 6)
    .map((g) => ({ ...g, top: st.street === 0 && field !== 'fold' ? [...g.hands[field]].filter(([, x]) => x > 0.2).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n]) => n).join(', ') : '' }));
  const valueRows = pick('value', 0.25), bluffRows = pick('bluff', 0.1), passRows = pick('pass', 0.4), foldRows = pick('fold', 0.4);
  const passName = call ? 'Je paie (call)' : 'Je check';
  const aggrName = st.street === 0 ? (st.raiseLevel ? 'relance' : 'open') : call ? 'raise' : 'mise';

  // How many: value vs bluff, and the river target for the size used.
  let howMany = null;
  const firstIn = st.street === 0 && st.raiseLevel === 0 && !st.limpers.length;
  if (sg.valueC + sg.bluffC > 0.5 && !firstIn) {
    const size = mainSize(node);
    const ratio = sg.bluffC > 0.05 ? sg.valueC / sg.bluffC : Infinity;
    let target = '';
    if (st.street === 3 && size) {
      const bet = size.to - st.currentBet;
      const b = bet / (pot(st) + (st.currentBet - st.streetBet[hero]));
      const share = b / (1 + 2 * b);
      target = ` À cette taille (${Math.round(b * 100)} % du pot), l'équilibre river est ${pc(share)} de bluffs, soit ${dec((1 - share) / share, 1)} value pour 1 bluff.${sg.bluffC / (sg.valueC + sg.bluffC) < share * 0.6 ? ' Ici on bluffe moins que l’équilibre : ajoute des mains sans showdown qui bloquent la value adverse, sinon un bon joueur fold tout ce qui ne bat pas ta value.' : sg.bluffC / (sg.valueC + sg.bluffC) > share * 1.5 ? ' Ici on bluffe plus que l’équilibre : un adversaire qui paie trop te fait perdre ces bluffs.' : ''}`;
    } else if (st.street > 0) target = ' Avant la river, les bluffs sont surtout des semi-bluffs : des tirages qui ont encore des outs.';
    else if (st.raiseLevel > 0) target = ' Les relances bluff se choisissent avec des bloqueurs (As, Rois suited) qui jouent mal à plat.';
    howMany = h('p.small.dt-how', h('strong', 'Combien : '),
      `${dec(sg.valueC, 0)} combos de value pour ${dec(sg.bluffC, 0)} de bluff`,
      Number.isFinite(ratio) ? ` (${dec(ratio, 1)} pour 1).` : ' (que de la value).', target);
  }

  let next = null;
  if ((st.street === 1 || st.street === 2) && vill >= 0) {
    const nc = nextCards(node, hero, vill);
    const chip = (x, good) => h('span.dt-card.' + (good ? 'up' : 'down'), { title: x.why }, h('strong', x.label), h('span.small', ` ${x.d > 0 ? '+' : ''}${dec(x.d * 100)} · ${x.why}`));
    next = h('div.dt-next',
      h('div.small.muted', `Force de range ${POS[hero]} : ${pc(nc.now)}`),
      nc.good.length ? h('div.dt-cards', h('span.small.muted', `Améliore ${POS[hero]} :`), nc.good.map((x) => chip(x, true))) : null,
      nc.bad.length ? h('div.dt-cards', h('span.small.muted', `Favorise ${POS[vill]} :`), nc.bad.map((x) => chip(x, false))) : null,
      h('p.small.muted', 'Points de force de range : part de la range adverse battue tout de suite sur ce board, avant / après la carte.'));
  }

  // Numbered sections, each in its own green-edged box.
  let n = 0;
  const sec = (title, ...kids) => h('div.dt-sec', h('div.dt-sec-title', h('span.dt-num', String(++n)), title), ...kids);
  return h('section.panel.dtree', { 'aria-label': 'Arbre décisionnel' },
    h('div.panel-title.dt-title', '🌳 Arbre décisionnel'),
    sec('La main', pathView(node), tx ? h('div.dt-tags', tx.tags.map((t) => h('span.pill', t))) : null),
    vs ? sec('Qui est favorisé', h('div.dt-bars',
      bar('Équité', hs.eq, vs.eq, POS[hero], POS[vill]),
      bar(st.street ? 'Double paire +' : 'Mains fortes', hs.strong, vs.strong, POS[hero], POS[vill], (x) => pc(x, 1)),
      bar(st.street ? 'Set et mieux' : 'Premium', hs.nut, vs.nut, POS[hero], POS[vill], (x) => pc(x, 1)))) : null,
    sec('Décision', h('div.dt-verdict.' + v.tone, h('strong', v.title), h('p.small', v.sub)),
      h('ul.dt-why', why.map((r) => h('li.' + (r.s > 0 ? 'up' : r.s < 0 ? 'down' : 'flat'), r.t)))),
    sec('Mes mains', groupList(firstIn ? 'J’ouvre pour la value' : `Je value (${aggrName})`, 'value', valueRows, 'value', sg.valueC, T, firstIn ? 'Mains devant les ranges qui restent à parler : on ouvre pour être payé.' : null),
    groupList(firstIn ? 'J’ouvre en steal' : `Je ${st.street === 1 || st.street === 2 ? 'bluffe / semi-bluffe' : 'bluffe'} (${aggrName})`, 'bluff', bluffRows, 'bluff', sg.bluffC, T, firstIn ? 'Mains moins fortes ouvertes pour voler les blindes et pour leur jouabilité (suited, connectées).' : st.street === 0 ? null : 'Mains qui misent sans être devant : tirages, bloqueurs, mains sans showdown.'),
    howMany,
    groupList(passName, 'pass', passRows, 'pass', sg.passC, T, call ? null : 'Mains moyennes qui gagnent souvent à l\'abattage, et quelques mains fortes pour protéger le check.'),
    groupList('Je fold', 'fold', foldRows, 'fold', sg.foldC, T, null)),
    next ? sec(`${st.street === 1 ? 'Turn' : 'River'} : ce qui change`, next) : null);
}
