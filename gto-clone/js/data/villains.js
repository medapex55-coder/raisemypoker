// Opponent profiles for Leakfinder's Live action tab: for every player the
// hero sat with, the same HUD counters as the hero's own (VPIP, PFR, 3-bet,
// c-bet…) plus a few more, and the hands they showed at showdown with the line
// they took on each street. Hand histories are only parsed at import, so the
// counters are summed then, one record per tournament in IndexedDB
// ("villains:<tournament key>"), and merged by screen name when the tab opens.
import { seatMap } from './decisions.js';
import { contributions } from './handstats.js';
import { parseCard } from '../engine/cards.js';
import { evalHand, evalCards } from '../engine/evaluator.js';
import { idbGet, idbSet, idbDel } from './idb.js';

const PREFIX = 'villains:';
const MAX_SD = 40; // shown hands kept per player and tournament
const r2 = (x) => Math.round(x * 100) / 100;

// ---------- one hand, one player ----------
// The counters for player P: key present = P had the chance, 1 = P did it.
export function playerFlags(hand, P, map = seatMap(hand)) {
  const f = {};
  if (!map) return f;
  const seatOf = new Map(hand.seats.map((s) => [s.name, s.seat]));
  const pos = (n) => map.get(seatOf.get(n));
  const pp = pos(P);
  const set = (k, hit) => { if (!(k in f)) f[k] = hit ? 1 : 0; };

  // ---- preflop ----
  let raises = 0, cold = 0, limpers = 0, firstRaiser = null, lastRaiser = null, acts = 0, folded = false;
  for (const a of hand.streets[0]) {
    const aggr = a.type === 'raise' || a.type === 'bet';
    if (a.name === P) {
      acts++;
      if (acts === 1) {
        set('VPIP', a.type === 'call' || aggr);
        set('PFR', aggr);
        if (!raises && !limpers && pp !== 5) {
          set('RFI', aggr);
          set('LIMP', a.type === 'call');
          if (pp >= 2 && pp <= 4) set('ATS', aggr);
        }
        if (raises === 1) {
          set(cold ? 'SQZ' : '3B', aggr);
          set('CC', a.type === 'call');
        }
        if (pp === 5 && raises === 1 && !cold && !limpers && pos(firstRaiser) >= 2 && pos(firstRaiser) <= 4) set('FBS', a.type === 'fold');
      } else {
        if (aggr || a.type === 'call') f.VPIP = 1;
        if (aggr) f.PFR = 1;
      }
      if (raises >= 2 && lastRaiser !== P) {
        set('4B', aggr);
        if (firstRaiser === P) set('F3B', a.type === 'fold');
      }
      if (a.type === 'fold') { folded = true; break; }
    }
    if (aggr) { raises++; cold = 0; if (!firstRaiser) firstRaiser = a.name; lastRaiser = a.name; }
    else if (a.type === 'call' && a.name !== P) { if (raises) cold++; else limpers++; }
  }
  if (!acts) return {}; // a walk, or all-in on the blind
  if (folded || !(hand.board || []).length) return f;

  // ---- postflop ----
  const all = hand.streets.flat();
  const sd = !!hand.showdown && !all.some((a) => a.name === P && a.type === 'fold');
  const won = (hand.collected?.[P] || 0) > 0;
  set('WTSD', sd);
  set('WWSF', won);
  if (sd) set('WSD', won);
  const [, flop = [], turn = [], river = []] = hand.streets;
  const isBet = (a) => a.type === 'bet' || a.type === 'raise';
  const firstOf = (acts, n) => acts.findIndex((a) => a.name === n);
  // The first bet of a street and P's answer to it (null if P never answered).
  const answer = (acts, by) => {
    const b = acts.findIndex(isBet);
    if (b < 0 || acts[b].name === P || (by && acts[b].name !== by)) return null;
    return acts.slice(b + 1).find((a) => a.name === P) || null;
  };
  const pfr = lastRaiser;
  if (pfr === P) {
    const i = firstOf(flop, P);
    if (i >= 0 && !flop.slice(0, i).some(isBet)) {
      set('CB', flop[i].type === 'bet');
      // Second barrel: the flop c-bet went through without a raise, and the turn is checked to P.
      if (flop[i].type === 'bet' && !flop.slice(i + 1).some(isBet)) {
        const j = firstOf(turn, P);
        if (j >= 0 && !turn.slice(0, j).some(isBet)) set('CB2', turn[j].type === 'bet');
      }
    }
  } else if (pfr) {
    const b = flop.findIndex(isBet);
    const iP = firstOf(flop, P), iR = firstOf(flop, pfr);
    // Donk bet: P leads into the preflop raiser.
    if (iP >= 0 && (iR < 0 || iP < iR) && !flop.slice(0, iP).some(isBet)) set('DONK', flop[iP].type === 'bet');
    if (b >= 0 && flop[b].name === pfr && flop[b].type === 'bet') {
      const reply = answer(flop, pfr);
      if (reply) {
        set('FCB', reply.type === 'fold');
        set('RCB', reply.type === 'raise');
        if (reply.type === 'call') {
          const t = turn.findIndex(isBet);
          if (t >= 0 && turn[t].name === pfr && !turn.slice(0, t).some(isBet)) {
            const r = answer(turn, pfr);
            if (r) set('FCB2', r.type === 'fold');
          }
        }
      }
    }
  }
  // Check-raise on any street: P checked, someone bet, P's next move.
  for (const acts of [flop, turn, river]) {
    const i = firstOf(acts, P);
    if (i < 0 || acts[i].type !== 'check') continue;
    const b = acts.findIndex((a, k) => k > i && isBet(a));
    if (b < 0) continue;
    const next = acts.slice(b + 1).find((a) => a.name === P);
    if (next) { set('XR', next.type === 'raise'); break; }
  }
  // River: bet when checked to (or first to act), and the answer to a river bet.
  const iRv = firstOf(river, P);
  if (iRv >= 0 && !river.slice(0, iRv).some(isBet)) set('RB', river[iRv].type === 'bet');
  const rvReply = answer(river);
  if (rvReply) set('FRB', rvReply.type === 'fold');
  let ag = 0, ca = 0;
  for (const acts of [flop, turn, river]) for (const a of acts) if (a.name === P) { if (isBet(a)) ag++; else if (a.type === 'call') ca++; }
  if (ag) f.ag = ag;
  if (ca) f.ca = ca;
  return f;
}

// ---------- what a shown hand was ----------
// M = brelan or better, 2P = two pair, OP = overpair, P1..P5 = top pair, 2nd
// pair… (a pocket pair below the top card counts as the pair it sits under),
// A = nothing (or only the board's pair).
export function madeHand(cards, board) {
  if (!cards || !board || board.length < 3) return null;
  const [a, b] = cards.match(/../g).map(parseCard);
  const bc = board.map(parseCard);
  const v = evalHand(a, b, bc);
  const cat = v >> 20;
  const boardV = evalCards(Int8Array.from(bc), bc.length);
  if (v === boardV) return 'A'; // plays the board
  const ra = a >> 2, rb = b >> 2;
  const br = [...new Set(bc.map((c) => c >> 2))].sort((x, y) => y - x);
  const bCount = (r) => bc.filter((c) => c >> 2 === r).length;
  // Brelan or better, unless the board already has it and the hand only adds a kicker (a better straight or flush still counts).
  if (cat >= 3) return cat === boardV >> 20 && ![4, 5, 8].includes(cat) ? 'A' : 'M';
  const pairIndex = (r) => 1 + br.filter((x) => x > r).length;
  if (ra === rb) {
    if (ra > br[0]) return 'OP';
    return 'P' + Math.min(5, pairIndex(ra));
  }
  const hits = [ra, rb].filter((r) => br.includes(r) && bCount(r) === 1);
  if (hits.length === 2) return '2P';
  if (hits.length === 1) return 'P' + Math.min(5, pairIndex(hits[0]));
  return 'A';
}
export const MADE_TEXT = { M: 'Brelan ou mieux', '2P': 'Double paire', OP: 'Overpair', P1: 'Top paire', P2: '2e paire', P3: '3e paire', P4: '4e paire', P5: '5e paire ou moins', A: 'Rien (hauteur)' };
export const MADE_LEVEL = { M: 4, '2P': 4, OP: 3, P1: 3, P2: 2, P3: 1, P4: 1, P5: 1, A: 0 };

// P's preflop line in words: "open", "call", "3-bet tapis"…
function preLine(acts, P) {
  const out = [];
  let raises = 0;
  for (const a of acts) {
    if (a.name === P) {
      let w = null;
      if (a.type === 'raise' || a.type === 'bet') w = ['open', '3-bet', '4-bet', '5-bet'][Math.min(raises, 3)];
      else if (a.type === 'call') w = raises === 0 ? 'limp' : raises === 1 ? 'call' : `call du ${raises + 1}-bet`;
      else if (a.type === 'check') w = 'check';
      else if (a.type === 'fold') w = 'fold';
      if (w) out.push(w + (a.allin ? ' tapis' : ''));
    }
    if (a.type === 'raise' || a.type === 'bet') raises++;
  }
  return out.join(', ');
}
// P's actions on a postflop street, one letter each: X check, B bet, R raise, C call, F fold.
const LETTER = { check: 'X', bet: 'B', raise: 'R', call: 'C', fold: 'F' };
const streetLine = (acts, P) => acts.filter((a) => a.name === P).map((a) => LETTER[a.type] || '').join('');

// ---------- one hand, everyone ----------
// heroes: the user's screen names. Returns { name: { f, sd?, hu?, net? } } for each opponent dealt in.
export function handVillains(hand, heroes) {
  const H = hand.hero;
  if (!H || !hand.cards) return {};
  const map = seatMap(hand);
  const out = {};
  const dealt = hand.seats.filter((s) => s.chips > 0).map((s) => s.name);
  const pre = hand.streets[0];
  const preIn = dealt.filter((n) => !pre.some((a) => a.name === n && a.type === 'fold'));
  const huWith = preIn.length === 2 && preIn.includes(H) ? preIn.find((n) => n !== H) : null;
  let heroNet = 0;
  if (huWith) {
    const c = contributions(hand);
    heroNet = r2(((hand.collected?.[H] || 0) - (c[H] || 0)) / (hand.bb || 1));
  }
  for (const P of dealt) {
    if (P === H || heroes.includes(P)) continue;
    const rec = { f: playerFlags(hand, P, map) };
    if (P === huWith) { rec.hu = 1; rec.net = heroNet; }
    const cards = hand.shown?.[P];
    const foldedP = hand.streets.flat().some((a) => a.name === P && a.type === 'fold');
    if (cards && !foldedP) {
      const board = hand.board || [];
      rec.sd = {
        c: cards, b: board.join(''), h: String(hand.id), at: hand.at || null,
        l: [preLine(pre, P), ...[1, 2, 3].map((s) => streetLine(hand.streets[s] || [], P))],
        m: madeHand(cards, board), w: (hand.collected?.[P] || 0) > 0 ? 1 : 0, vh: preIn.includes(H) && hand.showdown && !hand.streets.flat().some((a) => a.name === H && a.type === 'fold') ? 1 : 0,
      };
    }
    out[P] = rec;
  }
  return out;
}

// Adds hands to a tournament record: { ids: [...], p: { name: totals } }.
export function addHands(record, hands, heroes) {
  const ids = new Set(record.ids);
  for (const hand of hands) {
    const id = String(hand.id);
    if (ids.has(id)) continue;
    ids.add(id);
    const per = handVillains(hand, heroes);
    for (const name in per) {
      const v = per[name];
      const p = record.p[name] ||= { n: 0, hu: 0, net: 0, c: {}, ag: 0, ca: 0, sd: [], first: null, last: null };
      p.n++;
      const at = hand.at || null;
      if (at && (!p.first || at < p.first)) p.first = at;
      if (at && (!p.last || at > p.last)) p.last = at;
      if (v.hu) { p.hu++; p.net = r2(p.net + v.net); }
      for (const k in v.f) {
        if (k === 'ag') { p.ag += v.f.ag; continue; }
        if (k === 'ca') { p.ca += v.f.ca; continue; }
        const c = p.c[k] ||= [0, 0];
        c[0]++; c[1] += v.f[k];
      }
      if (v.sd && p.sd.length < MAX_SD) p.sd.push(v.sd);
    }
  }
  record.ids = [...ids];
  return record;
}

// ---------- storage ----------
let queue = Promise.resolve();
// Called by the import with the parsed hands of one tournament; runs in the background, in order.
export function storeHands(tkey, room, hands, heroes) {
  queue = queue.then(async () => {
    const rec = (await idbGet(PREFIX + tkey)) || { v: 1, room, ids: [], p: {} };
    rec.room = room;
    await idbSet(PREFIX + tkey, addHands(rec, hands, heroes));
  }).catch(() => {});
  return queue;
}
export function dropVillains(tkeys) {
  queue = queue.then(() => Promise.all(tkeys.map((k) => idbDel(PREFIX + k)))).catch(() => {});
  return queue;
}
export const villainsReady = () => queue;

// Every opponent across the given tournaments, merged by room + screen name.
export async function loadVillains(tkeys, heroes = []) {
  await queue;
  const recs = await Promise.all(tkeys.map((k) => idbGet(PREFIX + k)));
  const all = new Map();
  recs.forEach((rec, i) => {
    if (!rec) return;
    for (const name in rec.p) {
      if (heroes.includes(name)) continue;
      const src = rec.p[name];
      const key = `${rec.room}|${name}`;
      const p = all.get(key) || { key, name, room: rec.room, n: 0, hu: 0, net: 0, c: {}, ag: 0, ca: 0, sd: [], tours: 0, first: null, last: null };
      p.n += src.n; p.hu += src.hu; p.net = r2(p.net + src.net); p.ag += src.ag; p.ca += src.ca; p.tours++;
      for (const k in src.c) { const c = p.c[k] ||= [0, 0]; c[0] += src.c[k][0]; c[1] += src.c[k][1]; }
      p.sd.push(...src.sd.map((s) => ({ ...s, t: tkeys[i] })));
      if (src.first && (!p.first || src.first < p.first)) p.first = src.first;
      if (src.last && (!p.last || src.last > p.last)) p.last = src.last;
      all.set(key, p);
    }
  });
  return [...all.values()];
}

// ---------- reading a profile ----------
// A rate and whether there is enough to trust it.
export function rate(p, k, min = 8) {
  const c = p.c[k];
  if (!c || !c[0]) return { v: NaN, opp: 0, hit: 0, ok: false };
  return { v: c[1] / c[0], opp: c[0], hit: c[1], ok: c[0] >= min };
}
export const af = (p) => (p.ca ? p.ag / p.ca : p.ag ? Infinity : NaN);

export const TYPES = {
  unknown: { label: 'Pas assez de mains', tone: 'muted', desc: 'Moins de 20 mains avec lui : les chiffres ne veulent encore rien dire.' },
  maniac: { label: 'Maniaque', tone: 'neg', desc: 'Joue énormément de mains et relance tout le temps. Il bluffe beaucoup.' },
  station: { label: 'Calling station', tone: 'pos', desc: 'Entre dans beaucoup de pots en payant, relance peu. Il paie trop et bluffe peu.' },
  lag: { label: 'Loose agressif (LAG)', tone: 'warn', desc: 'Joue beaucoup de mains et les joue agressivement. Dangereux, mais il en fait trop.' },
  loosepassive: { label: 'Loose passif', tone: 'pos', desc: 'Joue trop de mains et paie plus qu\'il ne relance.' },
  nit: { label: 'Nit (très serré)', tone: 'warn', desc: 'Joue très peu de mains : quand il s\'engage, il a du jeu.' },
  tag: { label: 'Serré agressif (TAG)', tone: 'warn', desc: 'Profil de régulier : sélectif et agressif. Le plus difficile à exploiter.' },
  tightpassive: { label: 'Serré passif', tone: 'pos', desc: 'Joue peu de mains et relance peu : il attend les grosses mains.' },
  regular: { label: 'Joueur moyen', tone: 'muted', desc: 'Rien d\'extrême dans ses chiffres préflop.' },
};

export function playerType(p) {
  const vp = rate(p, 'VPIP', 20), pf = rate(p, 'PFR', 20);
  if (!vp.ok) return 'unknown';
  const v = vp.v * 100, r = pf.v * 100;
  if (v >= 45 && r >= 28) return 'maniac';
  if (v >= 35 && r < v * 0.45) return 'station';
  if (v >= 30 && r >= v * 0.6) return 'lag';
  if (v > 26 && r < v * 0.55) return 'loosepassive';
  if (v <= 14) return 'nit';
  if (v <= 27 && r >= v * 0.6) return 'tag';
  if (v <= 22) return 'tightpassive';
  return 'regular';
}

const LINE_WORD = { X: 'check', B: 'mise', R: 'relance', C: 'call', F: 'fold' };
export function lineText(code) {
  if (!code) return '';
  const m = { XC: 'check-call', XR: 'check-raise', XF: 'check-fold', X: 'check', B: 'mise', BC: 'mise puis call', BF: 'mise puis fold', C: 'call', R: 'relance', RC: 'relance puis call', BR: 'mise puis relance' };
  return m[code] || code.split('').map((l) => LINE_WORD[l]).join(' puis ');
}
const STREET = ['préflop', 'flop', 'turn', 'river'];
// "check-call au flop, au turn et à la river".
export function lineSentence(l) {
  const parts = [];
  for (let s = 1; s <= 3; s++) if (l[s]) parts.push([lineText(l[s]), STREET[s]]);
  if (!parts.length) return l[0] ? `${l[0]} préflop` : '';
  const groups = [];
  for (const [w, st] of parts) {
    const g = groups[groups.length - 1];
    if (g && g.w === w) g.st.push(st); else groups.push({ w, st: [st] });
  }
  const au = (st) => (st === 'river' ? 'à la river' : `au ${st}`);
  const list = (sts) => sts.map(au).reduce((a, x, i, arr) => (i === 0 ? x : a + (i === arr.length - 1 ? ' et ' : ', ') + x), '');
  return groups.map((g) => `${g.w} ${list(g.st)}`).join(', ');
}

// Plain-French reads and advice from the counters and the shown hands.
// Each item: { text, tone: 'neg'|'pos'|'info', ex? (a shown hand) }.
export function readPlayer(p) {
  const reads = [], tips = [];
  const R = (k, min) => rate(p, k, min);
  const P = (x) => Math.round(x * 100) + ' %';
  const vp = R('VPIP', 20), pf = R('PFR', 20);
  if (vp.ok) {
    if (vp.v >= 0.4) reads.push({ text: `Joue énormément de mains : ${P(vp.v)} (un joueur normal est vers 20-25 %).`, tone: 'neg' });
    else if (vp.v <= 0.14) reads.push({ text: `Joue très peu de mains : ${P(vp.v)} seulement.`, tone: 'info' });
    if (pf.ok && vp.v - pf.v >= 0.15) reads.push({ text: `Paie beaucoup avant le flop sans relancer (VPIP ${P(vp.v)}, relance ${P(pf.v)}).`, tone: 'neg' });
  }
  const limp = R('LIMP', 10);
  if (limp.ok && limp.v >= 0.15) { reads.push({ text: `Limpe souvent quand personne n'est entré avant lui (${P(limp.v)}).`, tone: 'neg' }); tips.push('Relance gros (iso-raise) ses limps avec une main correcte : il paiera hors de position avec une range faible.'); }
  const tb = R('3B', 12);
  if (tb.ok && tb.v >= 0.13) { reads.push({ text: `3-bet très souvent (${P(tb.v)}) : beaucoup de ses 3-bets sont des bluffs.`, tone: 'neg' }); tips.push('Face à ses 3-bets, 4-bet ou paie plus large qu\'en temps normal.'); }
  else if (tb.ok && tb.v <= 0.03) { reads.push({ text: `3-bet presque jamais (${P(tb.v)}) : un 3-bet de sa part = très grosse main.`, tone: 'info' }); tips.push('S\'il te 3-bet, couche les mains moyennes (AJ, KQ, petites paires).'); }
  const f3 = R('F3B', 6);
  if (f3.ok && f3.v >= 0.65) { reads.push({ text: `Se couche souvent face à un 3-bet (${P(f3.v)}).`, tone: 'pos' }); tips.push('Quand il ouvre, 3-bet le plus souvent, y compris en bluff (A5s, K9s…).'); }
  else if (f3.ok && f3.v <= 0.3) { reads.push({ text: `Ne lâche presque jamais face à un 3-bet (fold ${P(f3.v)}).`, tone: 'info' }); tips.push('Ne le 3-bet pas en bluff : 3-bet pour la value, il paiera.'); }
  const ats = R('ATS', 10);
  if (ats.ok && ats.v >= 0.55) { reads.push({ text: `Vole énormément les blindes depuis CO, BTN et SB (${P(ats.v)}).`, tone: 'neg' }); tips.push('Défends plus large de BB et 3-bet plus souvent contre ses vols.'); }
  else if (ats.ok && ats.v <= 0.2) reads.push({ text: `Vole rarement les blindes (${P(ats.v)}) : ses ouvertures de fin de parole sont fortes.`, tone: 'info' });
  const fbs = R('FBS', 6);
  if (fbs.ok && fbs.v >= 0.7) { reads.push({ text: `De BB, se couche souvent face à un vol (${P(fbs.v)}).`, tone: 'pos' }); tips.push('Ouvre très large quand il est de grosse blinde.'); }
  else if (fbs.ok && fbs.v <= 0.3) reads.push({ text: `De BB, défend presque toujours face à un vol (fold ${P(fbs.v)}).`, tone: 'info' });
  const cb = R('CB', 6), cb2 = R('CB2', 5);
  if (cb.ok && cb.v >= 0.8) { reads.push({ text: `C-bet presque tout le temps au flop (${P(cb.v)}), même sans rien.`, tone: 'neg' }); tips.push('Paie ou relance plus souvent ses c-bets au flop : beaucoup sont des bluffs.'); }
  else if (cb.ok && cb.v <= 0.35) { reads.push({ text: `C-bet rarement (${P(cb.v)}) : quand il mise au flop, il a souvent touché.`, tone: 'info' }); tips.push('Couche plus facilement face à ses mises flop. Quand il checke, mise : il abandonne souvent.'); }
  if (cb.ok && cb.v >= 0.55 && cb2.ok && cb2.v <= 0.35) { reads.push({ text: `Mise le flop mais abandonne souvent au turn (2e barrel ${P(cb2.v)}).`, tone: 'pos' }); tips.push('Paie son c-bet flop en position (float), puis mise le turn quand il checke.'); }
  const fcb = R('FCB', 6);
  if (fcb.ok && fcb.v >= 0.6) { reads.push({ text: `Se couche souvent face à un c-bet (${P(fcb.v)}).`, tone: 'pos' }); tips.push('C-bet presque toujours contre lui, avec une petite mise.'); }
  else if (fcb.ok && fcb.v <= 0.3) { reads.push({ text: `Paie presque toujours le c-bet (fold ${P(fcb.v)}).`, tone: 'info' }); tips.push('C-bet surtout quand tu as touché : bluffer au flop marche mal contre lui.'); }
  const donk = R('DONK', 8);
  if (donk.ok && donk.v >= 0.15) reads.push({ text: `Mise souvent au flop dans le relanceur (donk bet, ${P(donk.v)}).`, tone: 'neg' });
  const xr = R('XR', 6);
  if (xr.ok && xr.v >= 0.15) { reads.push({ text: `Check-raise souvent (${P(xr.v)}).`, tone: 'info' }); tips.push('Mise plus petit ou checke derrière avec les mains moyennes : il check-raise souvent.'); }
  const frb = R('FRB', 5);
  if (frb.ok && frb.v <= 0.3) { reads.push({ text: `Paie très souvent les mises à la river (fold ${P(frb.v)}).`, tone: 'pos' }); tips.push('À la river : mise pour la value (même avec top paire), ne bluffe pas.'); }
  else if (frb.ok && frb.v >= 0.65) { reads.push({ text: `Se couche souvent à la river face à une mise (${P(frb.v)}).`, tone: 'pos' }); tips.push('Bluffe-le à la river quand il a seulement payé jusque-là.'); }
  const wtsd = R('WTSD', 12);
  if (wtsd.ok && wtsd.v >= 0.36) reads.push({ text: `Va très souvent à l'abattage (${P(wtsd.v)} des flops vus).`, tone: 'pos' });
  const a = af(p);
  if (p.ag + p.ca >= 10) {
    if (a >= 4) { reads.push({ text: `Très agressif après le flop (AF ${a === Infinity ? '∞' : a.toFixed(1).replace('.', ',')}) : mise et relance bien plus qu'il ne paie.`, tone: 'neg' }); tips.push('Laisse-le miser : paie plus large avec tes mains moyennes et piège avec les fortes.'); }
    else if (a <= 1) { reads.push({ text: `Passif après le flop (AF ${a.toFixed(1).replace('.', ',')}) : il paie bien plus qu'il ne mise.`, tone: 'info' }); tips.push('Quand il mise ou relance après le flop, crois-le : il a une vraie main.'); }
  }

  // ---- shown hands ----
  const sd = p.sd.filter((s) => s.m);
  const level = (s) => MADE_LEVEL[s.m];
  const calledRiver = sd.filter((s) => s.l[3] && /C$/.test(s.l[3]) && !/[BR]/.test(s.l[3]));
  const weakCalls = calledRiver.filter((s) => level(s) <= 1);
  if (weakCalls.length >= 1 && calledRiver.length >= 2 && weakCalls.length / calledRiver.length >= 0.4) {
    const ex = weakCalls.find((s) => /C/.test(s.l[1]) && /C/.test(s.l[2])) || weakCalls[0];
    reads.push({ text: `Paie jusqu'à la river avec des mains faibles : ${weakCalls.length} fois sur ${calledRiver.length} river payées montrées.`, tone: 'pos', ex });
    tips.push('Value bet fin sur les trois rues : il paie avec 3e paire ou moins.');
  }
  const riverBets = sd.filter((s) => s.l[3] && /[BR]/.test(s.l[3]));
  const bluffs = riverBets.filter((s) => level(s) <= 1);
  if (bluffs.length && bluffs.length / riverBets.length >= 0.34) {
    reads.push({ text: `Mise la river avec des mains faibles ou rien : ${bluffs.length} fois sur ${riverBets.length} mises river montrées.`, tone: 'neg', ex: bluffs[0] });
    tips.push('Paie plus souvent ses mises river avec une main moyenne : il y met des bluffs.');
  } else if (riverBets.length >= 2 && riverBets.every((s) => level(s) >= 3)) {
    reads.push({ text: `Ses mises river montrées étaient toujours fortes (${riverBets.length} sur ${riverBets.length}).`, tone: 'info', ex: riverBets[0] });
    tips.push('Couche tes mains moyennes face à ses mises river.');
  }
  const slow = sd.filter((s) => level(s) === 4 && s.l[1] && !/[BR]/.test(s.l[1]) && !/[BR]/.test(s.l[2] || ''));
  if (slow.length) reads.push({ text: `A déjà joué lentement une grosse main (seulement check/call jusqu'à la river) : ${slow.length} fois.`, tone: 'info', ex: slow[0] });
  const raisesWeak = sd.filter((s) => s.l.slice(1).some((l) => /R/.test(l)) && level(s) <= 1);
  if (raisesWeak.length) reads.push({ text: `A déjà relancé après le flop avec une main faible ou un tirage : ${raisesWeak.length} fois.`, tone: 'neg', ex: raisesWeak[0] });

  // ---- by type, when nothing more specific was said ----
  const type = playerType(p);
  const generic = {
    maniac: 'Resserre-toi et laisse-le s\'enfoncer : paie ses relances avec des mains solides, ne bluffe pas.',
    station: 'Value bet gros et souvent, oublie les bluffs : il paie.',
    lag: 'Paie plus large en position, 3-bet ses ouvertures avec des mains fortes et quelques bluffs.',
    loosepassive: 'Isole-le en relançant, puis mise pour la value après le flop.',
    nit: 'Vole ses blindes sans relâche, mais respecte ses relances : couche les mains moyennes.',
    tag: 'Joue solide, sans exploitation forcée : choisis tes spots contre lui.',
    tightpassive: 'Mets la pression avec des mises : il lâche souvent sans main forte. Quand il relance, crois-le.',
  };
  if (generic[type] && !tips.includes(generic[type])) tips.unshift(generic[type]);
  return { type, reads, tips: [...new Set(tips)] };
}
