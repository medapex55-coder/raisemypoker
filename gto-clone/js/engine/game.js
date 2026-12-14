// 6-max NLHE game tree, blinds 0.5/1. The effective stack and the first-in open
// size come from the spot config (cfg). Preflop becomes heads-up as soon as a
// second player voluntarily enters a raised pot (everyone else folds), unless
// cfg.multiway is set; limped pots can always be multiway.
import { cardStr } from './cards.js';

// Seats 0..5 are the 6-max table. The early seats of bigger tables are added
// after them, so these six indices never change: 6 sits just before the LJ,
// then 7, then 8 (8-max uses 6 and 7, full ring all three).
export const POS = ['LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB', 'MP', 'UTG+1', 'UTG'];
// Preflop speaking order: a lower rank speaks first.
export const rank = (p) => (p >= 6 ? 5 - p : p);
// The seats dealt in at a table size (3, 6, 8 or 9), in preflop order.
export const tableSeats = (size) => (size === 3 ? [3, 4, 5] : [8, 7, 6, 0, 1, 2, 3, 4, 5].filter((p) => p < (size || 6)));
const seatCount = (cfg) => (cfg.stage !== 'hu' && (cfg.seats === 8 || cfg.seats === 9) ? cfg.seats : 6);
export const STACKS = [200, 100, 80, 70, 50, 40, 30, 25, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10];
export const OPEN_SIZES = ['limp', '2', '2.5', '4.5']; // '2.5' means the SB opens 3.5, '2' the SB opens 3
// Tournament stage = how much of the field is left. 'hu' is heads-up: only the
// SB (who is also the button) and the BB are dealt in.
export const STAGES = ['100', '50', '25', '10', 'semi', 'ft', 'hu'];
export const DEFAULT_CFG = Object.freeze({ stack: 100, open: '2.5', ko: false, stage: '100' });
export const SHOVE_STACK = 25; // at or below this depth, preflop all-in is always an option (the 25bb charts use it)
export const STREETS = ['Preflop', 'Flop', 'Turn', 'River'];
const POSTFLOP_ORDER = [4, 5, 8, 7, 6, 0, 1, 2, 3]; // SB first
const HU_POSTFLOP_ORDER = [5, 4, 0, 1, 2, 3]; // heads-up: the SB has the button and acts last
export const isHU = (st) => st.cfg.stage === 'hu';
const postflopOrder = (st) => (isHU(st) ? HU_POSTFLOP_ORDER : POSTFLOP_ORDER.filter((p) => p < st.folded.length));

const round = (x) => Math.round(x * 10) / 10;

export function initialState(cfg = DEFAULT_CFG) {
  const hu = cfg.stage === 'hu';
  const three = !hu && cfg.seats === 3; // 3-max: only the BTN, SB and BB are dealt in
  const n = seatCount(cfg);
  const blinds = () => Array.from({ length: n }, (_, i) => (i === 4 ? 0.5 : i === 5 ? 1 : 0));
  return {
    cfg,
    limpers: [],
    street: 0,
    board: [],
    invested: blinds(),
    streetBet: blinds(),
    folded: Array.from({ length: n }, (_, i) => (hu ? i < 4 : three && i < 3)),
    acted: Array(n).fill(false),
    toAct: hu ? 4 : three ? 3 : tableSeats(n)[0],
    currentBet: 1,
    raiseLevel: 0,
    streetRaises: 0,
    lastAggr: -1,
    prevAggr: -1,
    locked: false,
    needBoard: 0,
    terminal: null,
    winner: -1,
    history: [],
  };
}

const clone = (st) => ({
  ...st,
  board: st.board.slice(),
  invested: st.invested.slice(),
  streetBet: st.streetBet.slice(),
  folded: st.folded.slice(),
  acted: st.acted.slice(),
  limpers: st.limpers.slice(),
  history: st.history.slice(),
});

// Big blind ante: 1bb of dead money on every hand, as in the user's charts (which
// are all made with it). cfg.ante overrides it, for a real hand's own antes.
export const anteOf = (cfg) => cfg.ante ?? 1;
export const pot = (st) => st.invested.reduce((a, b) => a + b, 0) + anteOf(st.cfg);
export const remaining = (st, p) => st.cfg.stack - st.invested[p] - (p === 5 ? anteOf(st.cfg) : 0);
export const alive = (st) => st.folded.map((_, i) => i).filter((i) => !st.folded[i]);
export const toCallOf = (st, p) => Math.max(0, Math.min(st.currentBet - st.streetBet[p], remaining(st, p)));

export function opponentOf(st, p) {
  const others = alive(st).filter((i) => i !== p);
  if (others.length === 1) return others[0];
  if (st.lastAggr >= 0 && st.lastAggr !== p) return st.lastAggr;
  return -1; // several opponents: treat as a random hand
}

// In position = acts last postflop (against every player still in the hand).
export function isIP(st, p) {
  const others = alive(st).filter((i) => i !== p);
  const order = postflopOrder(st);
  if (others.length > 1) return others.every((o) => order.indexOf(p) > order.indexOf(o));
  const o = opponentOf(st, p);
  if (o < 0) return p === 3;
  return order.indexOf(p) > order.indexOf(o);
}

function preflopSizes(st, p) {
  const opener = st.lastAggr;
  if (st.raiseLevel === 0) {
    // Iso-raise: the base open size plus 1bb for each player who limped before.
    if (st.limpers.length) return round((st.cfg.open === 'limp' ? 2 : +st.cfg.open) + st.limpers.length);
    if (st.cfg.open === '2.5' && p === 4 && !isHU(st)) return 3.5;
    if (st.cfg.open === '2' && p === 4 && !isHU(st)) return 3;
    return st.cfg.open === 'limp' ? 2.5 : +st.cfg.open;
  }
  if (st.raiseLevel === 1) {
    const open = st.currentBet;
    const ip = postflopOrder(st).indexOf(p) > postflopOrder(st).indexOf(opener);
    // Below 50bb a limper re-raises small (2.5x, 7.5bb over 3bb at 25bb) so it stays a raise.
    if (st.limpers.includes(p) && st.cfg.stack < 50) return round(open * 2.5);
    return round(open * (ip ? 3 : 4));
  }
  if (st.raiseLevel === 2) return round(Math.round(st.currentBet * 2.3 * 2) / 2);
  return st.cfg.stack;
}

// Per-player settings from the Study "â¯" menu: cfg.players[seat] =
// { loose: 0..100 (50 neutral), sizes: { 1: [2.2], 2: [9], 3: [], post: [0.5], raise: [2.5] },
// keep: { 1: false } }. sizes are bb totals preflop (level 1 open, 2 3-bet,
// 3 4-bet), pot fractions for postflop bets and multipliers of the bet faced
// for postflop raises (raise); keep false drops the default size.
export const seatCfg = (cfg, p) => cfg.players?.[p] || {};
function sizesFor(st, p, level, defaults) {
  const s = seatCfg(st.cfg, p);
  const custom = s.sizes?.[level] || [];
  const list = s.keep?.[level] === false && custom.length ? custom : [...defaults, ...custom];
  return [...new Set(list)].sort((a, b) => a - b);
}

// Whether preflop all-in is offered next to the raise: always at 25bb and
// less, and below 50bb once someone limped or raised (the 25bb charts' all-ins
// fade out up to 50bb).
export const jamOption = (st) => st.cfg.stack <= SHOVE_STACK || (st.cfg.stack < 50 && (st.raiseLevel >= 1 || st.limpers.length > 0));

export function legalActions(st) {
  if (st.terminal || st.needBoard || st.toAct < 0) return [];
  const p = st.toAct;
  const call = toCallOf(st, p);
  const rem = remaining(st, p);
  const canRaise = rem > call && alive(st).some((q) => q !== p && remaining(st, q) > 0); // nobody to raise against once all the others are all-in
  const acts = [];
  const P = pot(st);
  if (st.street === 0) {
    if (call > 0) acts.push({ type: 'fold' });
    if (call === 0) acts.push({ type: 'check' });
    // Limping first in: always allowed for the SB, for every seat when the open size is "limp".
    else if (st.raiseLevel > 0 || st.limpers.length || p === 4 || st.cfg.open === 'limp') acts.push({ type: 'call', amount: call });
    const firstIn = st.raiseLevel === 0 && !st.limpers.length;
    if (st.raiseLevel <= 3 && canRaise && !(firstIn && st.cfg.open === 'limp')) {
      const level = st.raiseLevel + 1;
      const max = st.streetBet[p] + rem;
      const seen = new Set();
      for (const size of sizesFor(st, p, level, [preflopSizes(st, p)])) {
        let to = Math.min(size, max);
        if (to <= st.currentBet) continue;
        // A re-raise that commits almost half the stack goes all-in instead.
        if (st.raiseLevel >= 1 && to >= max * 0.45) to = max;
        if (seen.has(to)) continue;
        seen.add(to);
        acts.push({ type: to >= max ? 'allin' : 'raise', to, level });
      }
    }
    // Shoving next to the raise or limp (see jamOption).
    const jam = st.streetBet[p] + rem;
    if (jamOption(st) && st.raiseLevel <= 3 && canRaise && !acts.some((a) => a.type === 'allin')) {
      acts.push({ type: 'allin', to: jam, level: st.raiseLevel + 1 });
    }
    return acts;
  }
  if (call === 0) {
    acts.push({ type: 'check' });
    const seen = new Set();
    for (const f of sizesFor(st, p, 'post', [0.33, 0.75])) {
      let b = round(P * f);
      let type = 'bet';
      if (b >= rem * 0.67) { b = rem; type = 'allin'; }
      if (seen.has(b)) continue;
      seen.add(b);
      acts.push({ type, to: b, frac: f });
    }
    return acts;
  }
  acts.push({ type: 'fold' });
  acts.push({ type: 'call', amount: call });
  if (canRaise) {
    // Raise to 3x the bet by default (the "⋯" menu adds or replaces multipliers);
    // a third raise, or one that commits most of the stack, is all-in.
    const max = st.streetBet[p] + rem;
    const seen = new Set();
    for (const m of sizesFor(st, p, 'raise', [3])) {
      let to = round(st.currentBet * m);
      if (st.streetRaises >= 2 || to >= max * 0.6) to = max;
      if (seen.has(to)) continue;
      seen.add(to);
      acts.push({ type: to >= max ? 'allin' : 'raise', to });
    }
  }
  return acts;
}

function nextActor(st, from) {
  const order = st.street === 0 ? tableSeats(st.folded.length) : postflopOrder(st);
  const start = order.indexOf(from);
  for (let k = 1; k <= order.length; k++) {
    const p = order[(start + k) % order.length];
    if (st.folded[p] || remaining(st, p) <= 0) continue;
    if (!st.acted[p] || st.streetBet[p] < st.currentBet) return p;
  }
  return -1;
}

function endStreet(st) {
  const live = alive(st);
  st.prevAggr = st.lastAggr;
  st.street += 1;
  st.streetBet = st.folded.map(() => 0);
  st.acted = st.folded.map(() => false);
  st.currentBet = 0;
  st.streetRaises = 0;
  st.lastAggr = -1;
  if (st.street === 4) { st.terminal = 'showdown'; st.toAct = -1; st.street = 3; return; }
  st.needBoard = st.street === 1 ? 3 : 1;
  const canAct = live.filter((p) => remaining(st, p) > 0);
  st.toAct = canAct.length >= 2 ? postflopOrder(st).find((p) => canAct.includes(p)) : -1;
}

export function applyAction(st0, act) {
  const st = clone(st0);
  const p = st.toAct;
  const label = actionLabel(st0, act);
  const wasOpen = st.raiseLevel >= 1;
  const prevAggr = st.lastAggr;
  if (st.street === 0 && act.type === 'call' && st.raiseLevel === 0) st.limpers.push(p);
  if (act.type === 'fold') st.folded[p] = true;
  else if (act.type === 'call') {
    const put = toCallOf(st, p);
    st.streetBet[p] += put; st.invested[p] += put;
  } else if (act.type === 'bet' || act.type === 'raise' || act.type === 'allin') {
    const put = act.to - st.streetBet[p];
    st.streetBet[p] = act.to; st.invested[p] += put;
    if (act.to > st.currentBet) {
      st.currentBet = act.to;
      st.lastAggr = p;
      st.streetRaises += 1;
      if (st.street === 0) st.raiseLevel += 1;
      st.acted = st.acted.map((_, i) => i === p ? true : false);
    }
  }
  st.acted[p] = true;
  st.history.push({ kind: 'act', p, street: st.street, act, label });

  // Several players may limp. After a raise, the pot goes heads-up once someone
  // calls or re-raises (the raiser and that player stay in), unless the spot
  // allows multiway pots (cfg.multiway): then everyone may still call.
  if (st.street === 0 && !st.locked && wasOpen && act.type !== 'fold') {
    const others = alive(st).filter((i) => i !== p && i !== prevAggr);
    // Multiway, those players stay in: mark the state, it differs from the heads-up one.
    if (st.cfg.multiway) { if (others.length) st.mw = true; } else {
      others.forEach((i) => { st.folded[i] = true; });
      st.locked = true;
    }
  }
  const live = alive(st);
  if (live.length === 1) { st.terminal = 'fold'; st.winner = live[0]; st.toAct = -1; return st; }
  const nxt = nextActor(st, p);
  if (nxt >= 0) st.toAct = nxt;
  else endStreet(st);
  return st;
}

export function dealBoard(st0, cards) {
  const st = clone(st0);
  st.board.push(...cards);
  st.needBoard = 0;
  st.history.push({ kind: 'deal', street: st.street, cards: cards.slice() });
  if (st.toAct < 0) {
    // All-in: run the board out.
    if (st.street === 3) { st.terminal = 'showdown'; return st; }
    st.street += 1;
    st.needBoard = 1;
  }
  return st;
}

// Fold every player before `target` in an unopened pot.
export function foldTo(st0, target) {
  let st = st0;
  while (!st.terminal && !st.needBoard && st.toAct !== target && st.toAct >= 0) {
    const acts = legalActions(st);
    const f = acts.find((a) => a.type === 'fold');
    if (!f) break;
    st = applyAction(st, f);
  }
  return st;
}

export function replay(history, cfg = DEFAULT_CFG) {
  let st = initialState(cfg);
  for (const h of history) st = h.kind === 'deal' ? dealBoard(st, h.cards) : applyAction(st, h.act);
  return st;
}

export function actionKey(act) {
  if (act.type === 'fold') return 'F';
  if (act.type === 'check') return 'X';
  if (act.type === 'call') return 'C';
  return (act.type === 'allin' ? 'A' : 'R') + act.to;
}

export function stateKey(st) {
  const fmt = (st.cfg.seats && st.cfg.seats !== 6 ? '/' + st.cfg.seats + 'max' : '') + (st.cfg.ko ? '/ko' : '') + (st.cfg.stage && st.cfg.stage !== '100' ? '/' + st.cfg.stage : '') + (st.cfg.bf != null ? '/bf' + st.cfg.bf.toFixed(3) : '');
  const pl = st.cfg.players ? '/p' + JSON.stringify(st.cfg.players) : '';
  const cov = st.cfg.big != null ? '/big' + st.cfg.big : st.cfg.short != null ? '/short' + st.cfg.short : '';
  // Each seat's stack (the charts are read at the lowest one still in the hand).
  const ss = st.cfg.seatStacks ? '/s' + st.cfg.seatStacks.map((x) => Math.round(x || 0)).join(',') : '';
  return `${st.cfg.stack}bb/${st.cfg.open}${fmt}${anteOf(st.cfg) !== 1 ? '/ante' + anteOf(st.cfg) : ''}${st.mw ? '/mw' : ''}${pl}${cov}${ss}#` + st.history.map((h) => h.kind === 'deal' ? '/' + h.cards.map(cardStr).join('') : POS[h.p] + ':' + actionKey(h.act)).join('|');
}

export function actionLabel(st, act, units = 'bb') {
  const P = pot(st);
  const fmt = (to) => {
    if (units === 'pct' && st.street > 0) {
      const add = to - st.currentBet;
      return Math.round((add / (P + (st.currentBet - st.streetBet[st.toAct]))) * 100) + '%';
    }
    return +to.toFixed(1) + '';
  };
  switch (act.type) {
    case 'fold': return 'Fold';
    case 'check': return 'Check';
    case 'call': return st.street === 0 && st.raiseLevel === 0 ? 'Limp' : 'Call ' + +act.amount.toFixed(1);
    case 'allin': return 'All-in ' + +act.to.toFixed(1);
    case 'bet': return 'Bet ' + fmt(act.to);
    case 'raise':
      if (st.street === 0) return ['Raise', 'Raise', '3-bet', '4-bet', '5-bet'][act.level] + ' ' + act.to;
      return 'Raise ' + fmt(act.to);
    default: return act.type;
  }
}

// Colour role for an action, from passive to aggressive.
export function actionRole(st, act) {
  if (act.type === 'fold') return 'fold';
  if (act.type === 'check' || act.type === 'call') return 'call';
  if (act.type === 'allin') return 'allin';
  if (st.street === 0) {
    // Several raise sizes (custom sizings): smallest to biggest, three colours.
    const rs = act.type === 'raise' ? legalActions(st).filter((a) => a.type === 'raise') : [];
    if (rs.length > 1) {
      const i = rs.findIndex((a) => a.to === act.to);
      return i === 0 ? 'bet-s' : i === rs.length - 1 ? 'bet-l' : 'bet-m';
    }
    return act.level >= 3 ? 'bet-l' : 'bet-m';
  }
  if (act.type === 'raise') return 'bet-l';
  return act.frac && act.frac < 0.5 ? 'bet-s' : act.frac > 1 ? 'bet-l' : 'bet-m';
}

export function aggression(act) {
  return { fold: 0, check: 1, call: 1, bet: 2, raise: 3, allin: 4 }[act.type] + (act.to ? act.to / 1000 : 0);
}
