// In-browser test suite (no Node on this machine, so no Playwright).
// Unit tests for the engine, then flow tests that drive the real app in an
// iframe using roles and labels. Open /tests.html; results land in #summary.
import { parseCard, COMBOS, CLASSES, CLASS_BY_NAME, comboIndex, cardStr } from './engine/cards.js';
import { evalHand, classify } from './engine/evaluator.js';
import { rangeEquity, weightedMean } from './engine/equity.js';
import { levelOf, streakOf } from './data/progress.js';
import { playSessions, abi } from './data/playsessions.js';
import { planSlots, overlaps, maxMinutes, weekStart, weekHours, weeksHistory, fmtHours } from './data/program.js';
import { parseICS, toICS, googleLink, outlookLink } from './data/agenda.js';
import { initialState, applyAction, legalActions, foldTo, dealBoard, replay, POS, DEFAULT_CFG, alive, isIP, stateKey, pot, remaining } from './engine/game.js';
import { solve, createSolver } from './engine/solver.js';
import { createParallelSolver } from './engine/solver-parallel.js';
import { actionKey as lockKey } from './engine/game.js';
import { addSolution } from './engine/solutions.js';
import { analyze, comboFreqs, overallFreqs, rangeCombos, setOpenStyle, rangeScale, bbChart, rangesOf, pushFoldSpot, liveLine, openFreqs, chartDepthFor, chartStack } from './engine/strategy.js';
import { pushFoldNash, comboShare } from './engine/pushfold.js';
import { parseChartText, addUserCharts, getUserCharts, clearUserCharts, TEMPLATE, guessSpot, spotFromText, userChartsReady, vsSeats, lineVillains, spotTitle, seatLabel, spotFromTable } from './data/user-charts.js';
import { idbGet } from './data/idb.js';
import { detectGrid, sampleCells, clusterColors, gridFrom, imageDataOf, legendEntries, legendType, legendCodes, colorBoxes, seatRings } from './data/chart-image.js';
import { icmEquities, bubbleFactor, requiredEquity } from './engine/icm.js';
import { gradeDecision } from './ui/practice.js';
import { prizeLadder, splitPots, createTournament, fieldAt, heroBubbleFactor, tournamentReport, nextHand, settleHand } from './data/tournament.js';
import { parseFile } from './data/parsers.js';
import { extractDecisions, stackBucket } from './data/decisions.js';
import { analyzeDecisions, keyMetric, practiceSpotKey, spotKey, liveAction, spotState } from './data/leaks.js';
import { handIdFromLink, handUrl, parseWinamaxHand } from './data/winamax.js';
import { replayHand } from './data/handanalysis.js';
import { WINAMAX_HAND } from './fixture-winamax.js';
import { contributions, handResult, equityShare, handFlags, handRecord, heroBusted, results as handTotals, hudTotals } from './data/handstats.js';
import { playerFlags, madeHand, addHands, readPlayer, lineSentence } from './data/villains.js';

// Synthetic PokerStars files (made up for the tests, same layout as the real ones).
const PS_SUMMARY = `PokerStars Tournament #111, No Limit Hold'em
Buy-In: €4.50/€0.50 EUR
100 players
Total Prize Pool: €450.00 EUR
Tournament started 2026/10/19 1:00:00 CET [2026/10/18 19:00:00 ET]

  1: Alice (France), €100.00 (22.22%)
  2: Hero (France), €60.00 (13.33%)
You finished in 2nd place and received €60.00.
You made 1 re-entries for a total of €5.00.
`;
const PS_HANDS = `PokerStars Hand #1001: Tournament #111, €4.50+€0.50 EUR Hold'em No Limit - Level I (10/20) - 2026/10/19 1:00:00 CET [2026/10/18 19:00:00 ET]
Table '111 1' 9-max Seat #6 is the button
Seat 1: P1 (1500 in chips)
Seat 2: P2 (1500 in chips)
Seat 3: P3 (1500 in chips)
Seat 4: P4 (1500 in chips)
Seat 5: Hero (1500 in chips)
Seat 6: P6 (1500 in chips)
Seat 7: P7 (1500 in chips)
Seat 8: P8 (1500 in chips)
Seat 9: P9 (1500 in chips)
P7: posts small blind 10
P8: posts big blind 20
*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
P9: folds
P1: folds
P2: folds
P3: folds
P4: folds
Hero: raises 30 to 50
P6: folds
P7: folds
P8: raises 100 to 150
Hero: raises 1350 to 1500 and is all-in
P8: folds
*** SUMMARY ***
Total pot 320

PokerStars Hand #1002: Tournament #111, €4.50+€0.50 EUR Hold'em No Limit - Level V (100/200) - 2026/10/19 1:40:00 CET [2026/10/18 19:40:00 ET]
Table '111 1' 9-max Seat #6 is the button
Seat 3: P3 (9000 in chips)
Seat 6: P6 (2000 in chips)
Seat 7: P7 (5000 in chips)
Seat 8: Hero (2000 in chips)
P7: posts small blind 100
Hero: posts big blind 200
*** HOLE CARDS ***
Dealt to Hero [Qs Qh]
P3: folds
P6: raises 1800 to 2000 and is all-in
P7: folds
Hero: calls 1800 and is all-in
*** FLOP *** [2c 7d 9h]
*** SUMMARY ***
Hero wins €1.25 for eliminating P6 and their own bounty increases by €1.25 to €3.75
`;

const results = [];
async function test(id, name, fn) {
  try { await fn(); results.push({ id, name, ok: true }); }
  catch (e) { results.push({ id, name, ok: false, err: e.message }); }
}
const assert = (c, msg) => { if (!c) throw new Error(msg || 'assertion failed'); };
const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg}: ${a.toFixed(3)} not within ${tol} of ${b}`);
const cs = (s) => s.match(/../g).map(parseCard);
const ev = (hand, board) => { const [a, b] = cs(hand); return evalHand(a, b, cs(board)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = (st, type) => applyAction(st, legalActions(st).find((a) => a.type === type || (type === 'raise' && a.type === 'allin')));

// ---------- engine ----------
await test('U01', 'straight flush beats quads', () => assert(ev('AhKh', 'QhJhTh2c2d') > ev('2h2s', 'QhJhTh2c2d')));
await test('U02', 'wheel is a straight, below a six-high straight', () => {
  assert(ev('Ah2c', '3d4s5h9cKd') >> 20 === 4, 'wheel category');
  assert(ev('6h2c', '3d4s5h9cKd') > ev('Ah2c', '3d4s5h9cKd'), '6-high beats wheel');
});
await test('U03', 'flush beats straight; full house beats flush', () => {
  assert(ev('2h7h', 'AhKh9h8c6d') > ev('Tc7c', 'AhKh9h8c6d'), 'flush > straight');
  assert(ev('9s9d', '9hAhAs4h2c') > ev('Kh3h', '9hAhAs4h2c'), 'boat > flush');
});
await test('U04', 'two trips make a full house with the higher trips', () => {
  const v = ev('KcKd', 'KhQsQdQc2h');
  assert(v >> 20 === 6 && ((v >> 16) & 15) === 11, 'kings full');
});
await test('U05', 'kicker decides pairs', () => assert(ev('AsKd', 'Ah9c7d4s2h') > ev('AdQh', 'Ah9c7d4s2h')));
await test('U06', 'classify: set, overpair, top pair, flush draw, open-ended', () => {
  const c = (h, b) => { const [x, y] = cs(h); return classify(x, y, cs(b)); };
  assert(c('7s7d', '7hKc2d').made === 'Set', 'set');
  assert(c('QsQd', 'Jh7c2d').made === 'Overpair', 'overpair');
  assert(c('KsTd', 'Kh7c2d').made === 'Top pair', 'top pair');
  assert(c('As5s', 'Ks9s2d').draw === 'Flush draw', 'flush draw');
  assert(c('9c8d', 'Th7s2d').draw === 'Open-ended', 'oesd');
});
await test('U07', 'equity: AA vs KK preflop is about 82%', () => {
  const vill = new Float32Array(1326);
  CLASS_BY_NAME.KK.combos.forEach((i) => { vill[i] = 1; });
  const eq = rangeEquity(vill, [], 7);
  const aa = CLASS_BY_NAME.AA.combos.map((i) => eq[i]).reduce((a, b) => a + b) / 6;
  near(aa, 0.82, 0.08, 'AA vs KK');
});
await test('U08', 'equity: river is exact and blocked combos are NaN', () => {
  const board = cs('AhKhQh2c3d');
  const vill = new Float32Array(1326);
  vill[comboIndex(...cs('JhTh'))] = 1;
  const eq = rangeEquity(vill, board, 1);
  assert(eq[comboIndex(...cs('AsAd'))] === 0, 'set of aces loses to royal');
  assert(Number.isNaN(eq[comboIndex(...cs('Ah2s'))]), 'board-blocked combo is NaN');
});
await test('U09', 'game: everyone folds to the BB, hand over', () => {
  const st = foldTo(initialState(), 5);
  assert(st.terminal === 'fold' && POS[st.winner] === 'BB', 'BB wins');
});
await test('U10', 'game: BTN open, BB call needs a flop, BB acts first', () => {
  let st = act(foldTo(initialState(), 3), 'raise');
  st = act(foldTo(st, 5), 'call');
  assert(st.needBoard === 3, 'needs 3 cards');
  st = dealBoard(st, cs('2c7dKs'));
  assert(POS[st.toAct] === 'BB', 'BB first postflop');
});
await test('U11', 'game: a 3-bet makes the pot heads-up', () => {
  let st = act(initialState(), 'raise'); // LJ opens
  st = act(foldTo(st, 2), 'raise'); // CO 3-bets
  assert(st.folded.filter((f) => !f).length === 2 && POS[st.toAct] === 'LJ', 'LJ vs CO only');
});
await test('U12', 'game: all-in runs out to showdown', () => {
  let st = act(initialState(), 'raise');
  st = act(foldTo(st, 5), 'raise'); // BB 3-bet
  st = act(st, 'raise'); // 4-bet
  st = act(st, 'raise'); // jam
  st = act(st, 'call');
  st = dealBoard(st, cs('2c7dKs'));
  st = dealBoard(st, cs('9h'));
  st = dealBoard(st, cs('Jd'));
  assert(st.terminal === 'showdown', 'showdown after river');
});
await test('U13', 'strategy: every combo sums to 1 at preflop and flop nodes', () => {
  let st = act(foldTo(initialState(), 3), 'raise');
  st = act(foldTo(st, 5), 'call');
  st = dealBoard(st, cs('Td9s4h'));
  for (const s of [initialState(), st]) {
    const n = analyze(s);
    for (let i = 0; i < 1326; i += 7) {
      if (n.dead[COMBOS[i][0]] || n.dead[COMBOS[i][1]]) continue;
      const sum = comboFreqs(n, i).reduce((a, b) => a + b, 0);
      near(sum, 1, 1e-4, 'freq sum');
    }
  }
});
await test('U14', 'strategy: AA always opens, 72o never opens LJ; BTN opens wider than LJ', () => {
  const utg = analyze(initialState());
  const r = utg.actions.findIndex((a) => a.type === 'raise');
  assert(comboFreqs(utg, CLASS_BY_NAME.AA.combos[0])[r] === 1, 'AA');
  assert(comboFreqs(utg, CLASS_BY_NAME['72o'].combos[0])[r] === 0, '72o');
  const btn = analyze(foldTo(initialState(), 3));
  assert(overallFreqs(btn).freqs[1] > overallFreqs(utg).freqs[1], 'BTN wider');
});
await test('U15', 'ranges: BB range after calling equals its calling frequencies', () => {
  let st = act(foldTo(initialState(), 3), 'raise');
  st = foldTo(st, 5);
  const n = analyze(st);
  const k = n.actions.findIndex((a) => a.type === 'call');
  const expected = n.freqs[k].reduce((a, b) => a + b, 0);
  const after = analyze(act(st, 'call'));
  near(rangeCombos(after.ranges[5]), expected, 0.5, 'combo count');
});
await test('U16', 'grading: the top-frequency action is best; a 0% action is wrong or blunder', () => {
  const n = analyze(initialState());
  const i = CLASS_BY_NAME['72o'].combos[0];
  const f = comboFreqs(n, i);
  const top = f.indexOf(Math.max(...f));
  assert(gradeDecision(n, i, top, null).grade === 'best', 'best');
  const bad = gradeDecision(n, i, 1 - top, null);
  assert(['wrong', 'blunder'].includes(bad.grade) && bad.loss > 0, 'mistake with EV loss');
});
await test('U17', 'replay is deterministic: same line, same strategy', () => {
  const st = act(foldTo(initialState(), 2), 'raise');
  const again = replay(st.history);
  assert(analyze(st) === analyze(again), 'cached node reused');
});

await test('U18', 'open charts: first-in spots follow the user charts', () => {
  const at = (p, name) => {
    const n = analyze(foldTo(initialState(), p));
    const f = comboFreqs(n, CLASS_BY_NAME[name].combos[0]);
    return Object.fromEntries(n.actions.map((a, k) => [a.type === 'call' ? 'limp' : a.type, f[k]]));
  };
  assert(at(0, 'K5s').fold === 1, 'LJ folds K5s');
  assert(at(1, 'K6s').raise === 1, 'HJ raises K6s');
  assert(at(3, 'K2s').raise === 1 && at(3, 'K2o').fold === 1, 'BTN raises K2s, folds K2o');
  assert(at(2, 'A5o').raise > 0 && at(2, 'A5o').raise < 0.5, 'CO A5o is Loosifie: mostly fold in standard');
  const sbAA = at(4, 'AA');
  assert(sbAA.raise === 0.5 && sbAA.limp === 0.5, 'SB AA raise/limp 50/50');
  assert(at(4, 'T5o').fold === 1 && at(4, '72s').limp === 1, 'SB folds T5o, limps 72s');
});
await test('U19', 'open style: tight folds Tightfie, loose opens Loosifie', () => {
  const raiseOf = (p, name) => {
    const n = analyze(foldTo(initialState(), p));
    return comboFreqs(n, CLASS_BY_NAME[name].combos[0])[n.actions.findIndex((a) => a.type === 'raise')];
  };
  setOpenStyle('tight');
  const tight = raiseOf(1, 'QTo'); // HJ QTo is a Raise/Tightfie split
  setOpenStyle('standard');
  const std = raiseOf(0, 'K6s'); // LJ K6s is Loosifie
  setOpenStyle('loose');
  const loose = raiseOf(0, 'K6s');
  setOpenStyle('standard');
  assert(tight < 0.7, 'tight cuts the split cell');
  assert(std < 0.5 && loose > 0.8, 'loose opens Loosifie');
});
await test('U20', 'SB limp: BB gets check or iso-raise, then a flop', () => {
  let st = foldTo(initialState(), 4);
  st = act(st, 'call');
  assert(legalActions(st).map((a) => a.type).join() === 'check,raise', 'BB options');
  st = act(st, 'check');
  assert(st.needBoard === 3, 'limped pot goes to the flop');
});

await test('U21', 'stack: 20bb spots use 20bb and big re-raises go all-in', () => {
  const cfg = { stack: 20, open: '2.5' };
  let st = act(foldTo(initialState(cfg), 3), 'raise'); // BTN opens 2.5
  st = foldTo(st, 5);
  const threeBet = legalActions(st).find((a) => a.type === 'raise' || a.type === 'allin');
  assert(threeBet.type === 'allin' && threeBet.to === 19, '3-bet becomes a shove: 19bb to go, the ante is already paid');
  st = applyAction(st, threeBet);
  const n = analyze(st);
  assert(n.actions.map((a) => a.type).join() === 'fold,call', 'BTN can only fold or call');
  const callK = n.actions.findIndex((a) => a.type === 'call');
  assert(comboFreqs(n, CLASS_BY_NAME.AA.combos[0])[callK] === 1, 'AA calls the shove');
  assert(analyze(initialState(cfg)).key !== analyze(initialState()).key, 'different stack, different node');
});
await test('U22', 'open sizes: 2bb, 4.5bb and limp first in', () => {
  const opener = (open) => legalActions(initialState({ stack: 100, open })).map((a) => a.type + (a.to || '')).join();
  assert(opener('2') === 'fold,raise2', '2bb open');
  assert(opener('4.5') === 'fold,raise4.5', '4.5bb open');
  assert(opener('limp') === 'fold,call', 'limp only');
  const limpCfg = { stack: 100, open: 'limp' };
  const n = analyze(initialState(limpCfg));
  assert(comboFreqs(n, CLASS_BY_NAME.AA.combos[0])[1] === 1, 'LJ limps its raising range');
  let st = act(initialState(limpCfg), 'call'); // LJ limps
  st = act(foldTo(st, 2), 'raise'); // CO isolates
  st = foldTo(st, 0);
  assert(POS[st.toAct] === 'LJ', 'back to the limper');
  st = act(st, 'call');
  assert(st.folded.filter((f) => !f).length === 2, 'heads-up LJ vs CO once the limper calls');
});
await test('U23', 'iso sizing: base open + 1bb per limper', () => {
  const cfg = { stack: 100, open: '2' };
  let st = foldTo(initialState(cfg), 1);
  st = applyAction(st, { type: 'call', amount: 1 }); // HJ limps
  st = foldTo(st, 3); // CO folds
  assert(legalActions(st).find((a) => a.type === 'raise').to === 3, 'one limper: 2 + 1 = 3');
  let st2 = applyAction(initialState(cfg), { type: 'call', amount: 1 }); // LJ limps
  st2 = applyAction(st2, { type: 'call', amount: 1 }); // HJ over-limps
  assert(legalActions(st2).find((a) => a.type === 'raise').to === 4, 'two limpers: 2 + 1 + 1 = 4');
});
await test('U24', 'all-in strategy at 20bb and less', () => {
  const kinds = (stack) => legalActions(foldTo(initialState({ stack, open: '2.5' }), 3)).map((a) => a.type).join();
  assert(kinds(30) === 'fold,raise', 'no shove option at 30bb');
  assert(kinds(25) === 'fold,raise,allin', 'shove option at 25bb');
  const n = analyze(foldTo(initialState({ stack: 12, open: '2.5' }), 3));
  const iA = n.actions.findIndex((a) => a.type === 'allin');
  const f = comboFreqs(n, CLASS_BY_NAME.A5o.combos[0]);
  assert(f[iA] === 1, 'BTN 12bb shoves A5o');
  const n20 = analyze(foldTo(initialState({ stack: 20, open: '2.5' }), 3));
  const f20 = comboFreqs(n20, CLASS_BY_NAME.A5o.combos[0]);
  assert(f20[n20.actions.findIndex((a) => a.type === 'allin')] < 0.3, 'at 20bb most of it still min-raises');
});
await test('U24-X', 'exact-stack open charts (BTN 10-14bb) replace the push/fold equilibrium for that seat only', () => {
  const btn = (stack) => foldTo(initialState({ stack, open: '2' }), 3);
  assert(!pushFoldSpot(btn(14)) && !pushFoldSpot(btn(10)), 'BTN has a chart at 14bb and 10bb');
  assert(pushFoldSpot(foldTo(initialState({ stack: 14, open: '2' }), 2))?.kind === 'push' && pushFoldSpot(btn(15))?.kind === 'push', 'CO at 14bb and BTN at 15bb keep the equilibrium');
  const at = (stack, name) => {
    const n = analyze(btn(stack)), f = comboFreqs(n, CLASS_BY_NAME[name].combos[0]);
    const k = (t) => f[n.actions.findIndex((a) => a.type === t)];
    return k('allin') === 1 ? 'A' : k('raise') === 1 ? 'R' : k('fold') === 1 ? 'F' : '?';
  };
  const read = (stack, names) => names.map((x) => at(stack, x)).join('');
  assert(read(14, ['AA', 'ATs', 'A9s', 'K6s', 'K3s', 'K9o', 'J9o', '88', '77', 'A2o']) === 'RRARFRFRAA', `14bb: ${read(14, ['AA', 'ATs', 'A9s', 'K6s', 'K3s', 'K9o', 'J9o', '88', '77', 'A2o'])}`);
  assert(read(10, ['AA', 'AKs', 'KK', 'Q5s', 'Q4s', 'K8o', 'Q8o', 'T9o', '76s', '22']) === 'RARRFRFAAA', `10bb: ${read(10, ['AA', 'AKs', 'KK', 'Q5s', 'Q4s', 'K8o', 'Q8o', 'T9o', '76s', '22'])}`);
  // Shares of the chart, as on the source screenshots: 14bb raise 10.1 %, all-in 24.7 %; 10bb raise 2.6 %, all-in 36.5 %.
  const share = (stack, t) => { const n = analyze(btn(stack)); return overallFreqs(n).freqs[n.actions.findIndex((a) => a.type === t)]; };
  near(share(14, 'raise'), 0.101, 0.002, '14bb raise'); near(share(14, 'allin'), 0.247, 0.002, '14bb all-in');
  near(share(13, 'raise'), 0.063, 0.002, '13bb raise'); near(share(13, 'allin'), 0.27, 0.002, '13bb all-in');
  near(share(12, 'raise'), 0.038, 0.002, '12bb raise'); near(share(12, 'allin'), 0.302, 0.002, '12bb all-in');
  near(share(11, 'raise'), 0.03, 0.002, '11bb raise'); near(share(11, 'allin'), 0.315, 0.002, '11bb all-in');
  near(share(10, 'raise'), 0.026, 0.002, '10bb raise'); near(share(10, 'allin'), 0.365, 0.002, '10bb all-in');
});
await test('U24-Y', 'imported charts: text and JSON parse, then replace the open and BB charts at their stack', () => {
  const saved = getUserCharts();
  try {
    const t = parseChartText('open BTN 30bb\nraise: AA, KK, AKs\n\nBB vs BTN 30bb\nraise: AA\ncall: KK-22, AKs:0.5\n\nopen XX 30bb\nraise: AA', 't');
    assert(t.charts.length === 2 && t.errors.length === 1, `2 charts, 1 error: ${t.charts.length} / ${t.errors.join(' ; ')}`);
    assert(t.charts[1].grid[0][1] === 'c' && t.charts[1].grid[1][1] === 'C', 'AKs call 50 % -> c, KK call -> C');
    const tpl = parseChartText(TEMPLATE, 'modèle');
    assert(tpl.charts.length === 3 && !tpl.errors.length, `the template reads: ${tpl.errors.join(' ; ')}`);
    const j = parseChartText(JSON.stringify({ charts: [{ type: 'open', seat: 'CO', stack: 30, grid: Array(13).fill('RRRRRRRRRRRRR') }] }), 'j');
    assert(j.charts.length === 1, 'JSON chart');
    clearUserCharts();
    addUserCharts(t.charts);
    const btn = foldTo(initialState({ stack: 30, open: '2.5' }), 3);
    const freq = (n, name, type) => comboFreqs(n, CLASS_BY_NAME[name].combos[0])[n.actions.findIndex((a) => a.type === type)];
    const n = analyze(btn);
    assert(freq(n, 'AKs', 'raise') === 1 && freq(n, 'AQs', 'fold') === 1, 'BTN 30bb follows the imported chart, not the 25/50 blend');
    const bb = act(act(btn, 'raise'), 'fold');
    const ch = bbChart(bb);
    assert(ch && /importé/.test(ch.title) && ch.parts[0].depth === 30, 'BB vs BTN 30bb uses the imported chart');
    const nb = analyze(bb);
    assert(freq(nb, 'KK', 'call') === 1 && freq(nb, 'AA', 'raise') === 1, 'BB plays the imported chart');
  } finally { clearUserCharts(); addUserCharts(saved); }
});
await test('U24-Z', 'chart screenshots (.png, .jpg): grid found, colors grouped, every cell read, spot guessed from the file name', async () => {
  const { OPEN_CHARTS } = await import('./data/open-charts.js');
  const COL = { R: [232, 96, 60], T: [74, 144, 226], F: [43, 58, 85], L: [46, 204, 113] };
  const c = document.createElement('canvas'); c.width = 820; c.height = 900;
  const x = c.getContext('2d');
  x.fillStyle = '#14161c'; x.fillRect(0, 0, 820, 900);
  x.fillStyle = '#fff'; x.font = 'bold 28px sans-serif'; x.fillText('CO open 100bb', 40, 50);
  const cs = 700 / 13, rgb = (k) => `rgb(${COL[k].join(',')})`;
  CLASSES.forEach((cl) => {
    const code = OPEN_CHARTS.CO[cl.row][cl.col], px = 40 + cl.col * cs, py = 90 + cl.row * cs;
    if (code === 'X') { x.fillStyle = rgb('R'); x.fillRect(px, py, cs / 2, cs - 2); x.fillStyle = rgb('T'); x.fillRect(px + cs / 2, py, cs / 2 - 2, cs - 2); }
    else { x.fillStyle = rgb(code); x.fillRect(px, py, cs - 2, cs - 2); }
    x.fillStyle = '#fff'; x.font = '13px sans-serif'; x.fillText(cl.name, px + 6, py + 18);
  });
  x.fillStyle = rgb('R'); x.fillRect(40, 820, 120, 24); // a legend under the grid
  const jpg = new Image(); jpg.src = c.toDataURL('image/jpeg', 0.75); await jpg.decode();
  for (const [name, data] of [['png', c.getContext('2d').getImageData(0, 0, 820, 900)], ['jpg', imageDataOf(jpg)]]) {
    const rect = detectGrid(data);
    assert(Math.abs(rect.x0 - 40) <= 3 && Math.abs(rect.y0 - 90) <= 3 && Math.abs(rect.x1 - 740) <= 4 && Math.abs(rect.y1 - 790) <= 4, `${name}: grid at ${JSON.stringify(rect)}`);
    const r = clusterColors(sampleCells(data, rect));
    assert(r.clusters.length === 4, `${name}: 4 colors, got ${r.clusters.length}`);
    const codes = r.clusters.map((cl) => Object.entries(COL).reduce((b, [k, v]) => (Math.hypot(...v.map((t, i) => t - cl.rgb[i])) < b[1] ? [k, Math.hypot(...v.map((t, i) => t - cl.rgb[i]))] : b), ['?', 1e9])[0]);
    const g = gridFrom('open', r.of, codes);
    const bad = g.flatMap((row, i) => [...row].map((ch, j) => (ch === OPEN_CHARTS.CO[i][j] ? null : CLASSES[i * 13 + j].name))).filter(Boolean);
    assert(!bad.length, `${name}: wrong cells ${bad.join(' ')}`);
  }
  const s = (n) => JSON.stringify(guessSpot(n));
  assert(s('BB vs CO 25bb.png') === JSON.stringify({ type: 'bb', seat: 'CO', stack: 25 }), s('BB vs CO 25bb.png'));
  assert(s('open_BTN_30bb.jpg') === JSON.stringify({ type: 'open', seat: 'BTN', stack: 30 }), s('open_BTN_30bb.jpg'));
  assert(guessSpot('SB 19bb.jpeg').seat === 'SB' && guessSpot('SB 19bb.jpeg').type === 'open', s('SB 19bb.jpeg'));
  assert(guessSpot('BB vs limp 20bb.png').seat === 'vsLimp', s('BB vs limp 20bb.png'));
});
await test('U24-T', 'text read on a chart image gives its spot and stack (OCR slips fixed)', () => {
  const cases = {
    'CO open 20bb': 'open CO 20', 'Cutoff RFI 20 BB': 'open CO 20', 'Button - Open - 30BB': 'open BTN 30', 'SB open 2Obb': 'open SB 20',
    'HJ RFI l5bb': 'open HJ 15', 'UTG 100BB': 'open LJ 100', 'BB vs BTN 25bb': 'bb BTN 25', 'BB vs CO\n25 bb': 'bb CO 25',
    'Big Blind vs SB limp 20bb': 'bb vsLimp 20', 'BB vs SB limp-raise 25bb': 'bb vsLimp3bet 25', 'BB vs SB limp shove 20bb': 'bb vsLimpShove 20',
    '6-max MTT · SB open · 19bb': 'open SB 19',
    // The title wins over the legend: bet sizes are not stacks, a legend "Limp" is not "BB vs limp".
    'B Raise 3bb\nBl Limp\n"Fold\n\nSB-Open-19BB': 'open SB 19', 'BB vs BTN 25bb\nRaise\nCall\nLimp\nFold': 'bb BTN 25', 'Raise 2.5bb\nFold\nBTN open\n40bb': 'open BTN 40',
  };
  for (const [text, want] of Object.entries(cases)) {
    const f = spotFromText(text);
    assert(`${f.type} ${f.seat} ${f.stack}` === want, `« ${text} » -> ${f.type} ${f.seat} ${f.stack}, attendu ${want}`);
  }
});
await test('U24-P', 'charts added to the solver are saved in IndexedDB too: a full localStorage does not lose them', async () => {
  await userChartsReady;
  const saved = getUserCharts();
  const realSet = Storage.prototype.setItem;
  try {
    // localStorage full: every write refused.
    Storage.prototype.setItem = function () { throw new DOMException('quota', 'QuotaExceededError'); };
    clearUserCharts();
    addUserCharts([{ type: 'open', seat: 'HJ', stack: 40, grid: Array(13).fill('RRRRRRFFFFFFF') }]);
    Storage.prototype.setItem = realSet;
    await sleep(150);
    const rec = await idbGet('rmp.userCharts.v1');
    assert(rec && rec.charts.length === 1 && rec.charts[0].seat === 'HJ' && rec.charts[0].stack === 40, `IndexedDB copy: ${JSON.stringify(rec)}`);
  } finally {
    Storage.prototype.setItem = realSet;
    clearUserCharts(); addUserCharts(saved);
  }
});
await test('U24-L', 'chart legend: each word takes the color of its swatch or of its box, colors get their action, the legend tells open from BB', () => {
  const c = document.createElement('canvas'); c.width = 700; c.height = 200;
  const x = c.getContext('2d');
  x.fillStyle = '#14161c'; x.fillRect(0, 0, 700, 200);
  const sw = { R: [192, 57, 43], F: [189, 195, 199], C: [22, 160, 133], B: [211, 84, 0] };
  const rgb = (k) => `rgb(${sw[k].join(',')})`;
  // Swatch legend: [■] Raise   [■] Fold (the next entry's swatch must not count).
  x.fillStyle = rgb('R'); x.fillRect(20, 20, 26, 26); x.fillStyle = rgb('F'); x.fillRect(150, 20, 26, 26);
  // Box legend: "Call" and "3bet light" written inside their colored box.
  x.fillStyle = rgb('C'); x.fillRect(20, 100, 80, 40); x.fillStyle = rgb('B'); x.fillRect(130, 100, 140, 40);
  const img = x.getImageData(0, 0, 700, 200);
  const words = [
    { text: 'Raise', x0: 56, y0: 24, x1: 110, y1: 42, line: 'Raise Fold' },
    { text: 'Fold', x0: 186, y0: 24, x1: 225, y1: 42, line: 'Raise Fold' },
    { text: 'Call', x0: 34, y0: 110, x1: 80, y1: 130, rgb: sw.C },
    { text: '3bet', x0: 142, y0: 110, x1: 190, y1: 130, rgb: sw.B },
    { text: 'light', x0: 198, y0: 110, x1: 250, y1: 130, rgb: sw.B },
    { text: 'CO', x0: 400, y0: 20, x1: 430, y1: 40, line: 'BB vs CO 25bb' }, // the title is not legend
  ];
  const e = legendEntries(img, words);
  const got = Object.fromEntries(e.map((en) => [en.action, en.colors[0].join(',')]));
  assert(got.raise === sw.R.join(',') && got.fold === sw.F.join(',') && got.call === sw.C.join(',') && got.light === sw.B.join(','), JSON.stringify(got));
  assert(legendType(e) === 'bb', 'call and 3bet light: a BB chart');
  const clusters = [{ rgb: [190, 60, 45] }, { rgb: [20, 158, 130] }, { rgb: [100, 100, 255] }];
  const codes = legendCodes(e, clusters, 'bb');
  assert(codes[0]?.code === 'R' && codes[1]?.code === 'C' && codes[2] === null, JSON.stringify(codes));
  const boxes = colorBoxes(img, null);
  assert(boxes.length === 2 && boxes.every((b) => b.y0 >= 98), `two text boxes, not the square swatches: ${JSON.stringify(boxes)}`);
});
await test('U24-V', 'charts for other spots: a seat facing an open, an open shove or a 3bet, read from titles and played by the solver', () => {
  const cases = {
    'CO vs LJ open 25bb': 'vs CO LJ open 25', 'BTN vs CO 40bb': 'vs BTN CO open 40', 'BB vs BTN shove 15bb': 'vs BB BTN shove 15',
    'SB vs CO open shove 12bb': 'vs SB CO shove 12', 'LJ vs 3bet BTN 40bb': 'vs LJ BTN 3bet 40', 'CO vs BTN 30bb': 'vs CO BTN 3bet 30',
    'BTN vs LJ 3bet 25bb': 'vs BTN LJ open 25', 'BB vs CO 20bb': 'bb CO undefined undefined 20', 'LJ open shove 12bb': 'open LJ undefined undefined 12',
  };
  for (const [text, want] of Object.entries(cases)) {
    const f = spotFromText(text);
    assert(`${f.type} ${f.seat} ${f.vs} ${f.line} ${f.stack}` === want, `« ${text} » -> ${f.type} ${f.seat} ${f.vs} ${f.line} ${f.stack}, attendu ${want}`);
  }
  const g = guessSpot('CO vs LJ 25bb.png');
  assert(g.type === 'vs' && g.seat === 'CO' && g.vs === 'LJ' && g.line === 'open', `file name: ${JSON.stringify(g)}`);
  const saved = getUserCharts();
  try {
    const t = parseChartText('CO vs open LJ 30bb\nraise: AA, KK\ncall: QQ-99, AKs\n\nBB vs shove BTN 15bb\ncall: 22+, A2s+, KTs+\n\nLJ vs 3bet BTN 30bb\nraise: AA\ncall: KK-TT, AKs\n\nLJ vs open BTN 30bb\nraise: AA', 't');
    assert(t.charts.length === 3 && t.errors.length === 1, `3 charts, 1 error (LJ can't face the BTN's open): ${t.charts.length} / ${t.errors.join(' ; ')}`);
    clearUserCharts();
    addUserCharts(t.charts);
    const freq = (n, name, type) => comboFreqs(n, CLASS_BY_NAME[name].combos[0])[n.actions.findIndex((a) => a.type === type)];
    // CO facing the LJ's 30bb open.
    const lj = act(initialState({ stack: 30, open: '2.5' }), 'raise');
    const co = act(lj, 'fold');
    assert(co.toAct === 2 && /importé/.test(bbChart(co)?.title || ''), `CO vs LJ uses the imported chart: ${bbChart(co)?.title}`);
    const nc = analyze(co);
    assert(freq(nc, 'KK', 'raise') > 0.99 && freq(nc, 'JJ', 'call') === 1 && freq(nc, 'AQs', 'fold') === 1, 'CO plays the imported chart');
    // BB facing the BTN's 15bb shove: the chart, not the push/fold equilibrium.
    let s = foldTo(initialState({ stack: 15, open: '2' }), 3);
    s = act(s, 'allin'); s = act(s, 'fold');
    assert(s.toAct === 5 && !pushFoldSpot(s) && /importé/.test(bbChart(s)?.title || ''), 'BB vs BTN shove uses the imported chart');
    const ns = analyze(s);
    assert(freq(ns, '22', 'call') === 1 && freq(ns, 'K9s', 'fold') === 1, 'BB calls the chart\'s range');
    // The LJ facing the BTN's 3bet.
    const b = act(foldTo(lj, 3), 'raise'); // the 3bet makes the pot heads-up: back to the LJ
    assert(b.toAct === 0 && b.raiseLevel === 2 && /importé/.test(bbChart(b)?.title || ''), `LJ vs 3bet BTN uses the imported chart: ${bbChart(b)?.title} (${b.toAct})`);
    const nb = analyze(b);
    assert(freq(nb, 'QQ', 'call') === 1 && freq(nb, 'AQs', 'fold') === 1, 'LJ plays the imported chart vs the 3bet');
  } finally { clearUserCharts(); addUserCharts(saved); }
});
await test('U24-W', 'more spots: a shove from any seat (open shove or 3bet shove) and the BB facing the SB\'s 3bet after its limp', () => {
  assert(vsSeats('shove', 'BB').join() === 'LJ,HJ,CO,BTN,SB' && lineVillains('shove').length === 6, `shove seats: ${vsSeats('shove', 'BB')}`);
  assert(vsSeats('3bet', 'SB').join() === 'LJ,HJ,CO,BTN,BB', `3bet by the SB: ${vsSeats('3bet', 'SB')}`);
  const cases = {
    'LJ vs BTN 3bet shove 20bb': 'vs LJ BTN shove 20', 'CO vs shove BB 15bb': 'vs CO BB shove 15', 'BB vs SB 3bet 25bb': 'vs BB SB 3bet 25',
    'SB 3b-shove vs CO 12bb': 'vs SB CO open 12', 'BB 3bet shove vs BTN 15bb': 'bb BTN undefined undefined 15',
  };
  for (const [text, want] of Object.entries(cases)) {
    const f = spotFromText(text);
    assert(`${f.type} ${f.seat} ${f.vs} ${f.line} ${f.stack}` === want, `« ${text} » -> ${f.type} ${f.seat} ${f.vs} ${f.line} ${f.stack}, attendu ${want}`);
  }
  assert(spotTitle({ type: 'vs', seat: 'LJ', vs: 'BTN', line: 'shove' }) === 'LJ vs 3bet-tapis BTN', 'title of a 3bet shove');
  const back = spotFromText('LJ vs 3bet-tapis BTN 20bb');
  assert(back.line === 'shove' && back.seat === 'LJ' && back.vs === 'BTN', `title read back: ${JSON.stringify(back)}`);
  const saved = getUserCharts();
  try {
    clearUserCharts();
    const C = Array(13).fill('CCCCCCCCCCCCC'), F = Array(13).fill('FFFFFFFFFFFFF');
    addUserCharts([
      { type: 'vs', seat: 'LJ', vs: 'BTN', line: 'shove', stack: 20, grid: C },
      { type: 'vs', seat: 'BB', vs: 'SB', line: '3bet', stack: 25, grid: F },
    ]);
    const freq = (n, name, type) => comboFreqs(n, CLASS_BY_NAME[name].combos[0])[n.actions.findIndex((a) => a.type === type)];
    // The LJ opens, the BTN 3bet shoves: the LJ calls everything (its chart).
    let s = act(initialState({ stack: 20, open: '2' }), 'raise');
    s = act(foldTo(s, 3), 'allin');
    assert(s.toAct === 0 && /importé/.test(bbChart(s)?.title || ''), `LJ vs 3bet shove BTN uses the imported chart: ${bbChart(s)?.title} (${s.toAct})`);
    assert(freq(analyze(s), '72o', 'call') === 1, 'LJ calls 72o as the chart says');
    // SB limps, BB raises, SB 3bets: the BB folds everything (its chart).
    let l = act(foldTo(initialState({ stack: 25, open: '2' }), 4), 'call');
    l = act(act(l, 'raise'), 'raise');
    assert(l.toAct === 5 && /importé/.test(bbChart(l)?.title || '') && /3bet SB/.test(bbChart(l)?.title || ''), `BB vs 3bet SB uses the imported chart: ${bbChart(l)?.title} (${l.toAct})`);
    assert(freq(analyze(l), 'AA', 'fold') === 1, 'BB folds AA as the chart says');
  } finally { clearUserCharts(); addUserCharts(saved); }
});
await test('U24-B', 'BvB: the SB facing the BB\'s raise after its limp, and the BB vs the SB\'s limp from "Face à un open"', () => {
  assert(vsSeats('open', 'BB').join() === 'SB' && lineVillains('open').includes('BB'), `SB vs BB raise: ${vsSeats('open', 'BB')}`);
  assert(spotTitle({ type: 'vs', seat: 'SB', vs: 'BB', line: 'open' }) === 'SB vs relance BB', 'title');
  const back = spotFromText('SB vs relance BB 25bb');
  assert(back.type === 'vs' && back.seat === 'SB' && back.vs === 'BB' && back.line === 'open', `title read back: ${JSON.stringify(back)}`);
  const t = parseChartText('SB vs open BB 25bb\nraise: AA\ncall: KK-22', 't');
  assert(t.charts.length === 1 && !t.errors.length, `parsed: ${t.errors.join(' ; ')}`);
  const saved = getUserCharts();
  try {
    clearUserCharts();
    addUserCharts(t.charts);
    const freq = (n, name, type) => comboFreqs(n, CLASS_BY_NAME[name].combos[0])[n.actions.findIndex((a) => a.type === type)];
    let s = act(foldTo(initialState({ stack: 25, open: '2' }), 4), 'call'); // SB limps
    s = act(s, 'raise'); // BB raises
    assert(s.toAct === 4 && /relance BB/.test(bbChart(s)?.title || ''), `SB vs BB raise uses the imported chart: ${bbChart(s)?.title}`);
    const n = analyze(s);
    assert(freq(n, 'AA', 'raise') > 0.99 && freq(n, '22', 'call') === 1 && freq(n, 'AKs', 'fold') === 1, 'SB plays the imported chart');
  } finally { clearUserCharts(); addUserCharts(saved); }
});
await test('U24-E', 'stacks that differ: the charts are read at the lowest stack among the players still in (a player who folded no longer counts)', () => {
  const saved = getUserCharts();
  try {
    clearUserCharts();
    const F = Array(13).fill('FFFFFFFFFFFFF'), C = Array(13).fill('CCCCCCCCCCCCC');
    addUserCharts([
      { type: 'vs', seat: 'BTN', vs: 'CO', line: 'open', stack: 20, grid: F },
      { type: 'vs', seat: 'BTN', vs: 'CO', line: 'open', stack: 50, grid: C },
    ]);
    // The reported hand: LJ 50.9, HJ 19 (folds), CO 52.7 opens, BTN 41.3, SB 51.1, BB 49.
    const btn = (seatStacks) => {
      let s = initialState({ stack: 41, open: '2.5', seatStacks });
      s = act(act(s, 'fold'), 'fold'); // LJ, HJ
      return act(s, 'raise'); // the CO opens, the BTN decides
    };
    const s = btn([50.9, 19, 52.7, 41.3, 51.1, 49]);
    assert(s.toAct === 3 && chartStack(s) === 41, `chart stack 41 (the HJ's 19bb folded): ${chartStack(s)}`);
    assert(bbChart(s)?.parts[0].depth === 50, `BTN vs CO at 41bb plays the 50bb chart: ${bbChart(s)?.parts[0].depth}`);
    // The SB still in with 19bb: the 20bb chart. Once the BTN and the SB fold,
    // the BB (49bb) faces the CO (52.7bb): 49bb.
    const short = btn([50.9, 49, 52.7, 41.3, 19, 49]);
    assert(chartStack(short) === 19 && bbChart(short)?.parts[0].depth === 20, `SB 19bb still in: ${chartStack(short)} / ${bbChart(short)?.parts[0].depth}`);
    const bb = act(act(short, 'fold'), 'fold');
    assert(bb.toAct === 5 && chartStack(bb) === 49, `after the SB folds: ${chartStack(bb)}`);
  } finally { clearUserCharts(); addUserCharts(saved); }
});
await test('U24-N','no chart at the stack: the chart imported for the same spot at the nearest stack plays', () => {
  const saved = getUserCharts();
  try {
    clearUserCharts();
    const C = Array(13).fill('CCCCCCCCCCCCC'), F = Array(13).fill('FFFFFFFFFFFFF'), R = Array(13).fill('RRRRRRRRRRRRR');
    addUserCharts([
      { type: 'vs', seat: 'BB', vs: 'BTN', line: 'shove', stack: 15, grid: C },
      { type: 'vs', seat: 'BB', vs: 'BTN', line: 'shove', stack: 30, grid: F },
      { type: 'vs', seat: 'CO', vs: 'LJ', line: 'open', stack: 30, grid: F },
      { type: 'open', seat: 'CO', stack: 40, grid: F },
      { type: 'bb', seat: 'CO', stack: 70, grid: R },
    ]);
    const freq = (n, name, type) => comboFreqs(n, CLASS_BY_NAME[name].combos[0])[n.actions.findIndex((a) => a.type === type)];
    const bbVsShove = (stack) => act(act(foldTo(initialState({ stack, open: '2' }), 3), 'allin'), 'fold');
    // 13bb and 18bb: the 15bb chart (nearest), not push/fold; 25bb: 30bb is nearer.
    for (const stack of [13, 18]) {
      const s = bbVsShove(stack), ch = bbChart(s);
      assert(!pushFoldSpot(s) && ch?.parts[0].depth === 15, `BB vs BTN shove ${stack}bb plays the 15bb chart: ${ch?.parts[0].depth}`);
      assert(freq(analyze(s), '72o', 'call') === 1, `${stack}bb: calls 72o as the 15bb chart says`);
    }
    assert(bbChart(bbVsShove(25))?.parts[0].depth === 30, 'BB vs BTN shove 25bb plays the 30bb chart');
    // CO facing the LJ's open at 25 and 100bb: the 30bb chart, the only one.
    for (const stack of [25, 100]) {
      const co = act(act(initialState({ stack, open: '2.5' }), 'raise'), 'fold');
      assert(bbChart(co)?.parts[0].depth === 30 && freq(analyze(co), 'AA', 'fold') === 1, `CO vs LJ ${stack}bb plays the 30bb chart`);
    }
    // CO first in: 35bb is nearer the imported 40bb than the built-in 25 and 50bb; 30bb nearer 25bb.
    assert(chartDepthFor(2, 35) === 40 && freq(analyze(foldTo(initialState({ stack: 35, open: '2' }), 2)), 'AA', 'fold') === 1, 'CO open 35bb plays the 40bb import');
    assert(chartDepthFor(2, 30) !== 40, 'CO open 30bb keeps the built-in charts');
    // BB vs the CO's 80bb open: the 70bb import (no built-in BB chart deeper than 50bb).
    const bch = bbChart(foldTo(act(foldTo(initialState({ stack: 80, open: '2.5' }), 2), 'raise'), 5));
    assert(bch?.parts[0].depth === 70 && /importé/.test(bch.title), `BB vs CO 80bb plays the 70bb import: ${bch?.parts[0].depth} ${bch?.title}`);
    // Removed: back to the model.
    clearUserCharts();
    assert(!bbChart(bbVsShove(18)) && pushFoldSpot(bbVsShove(13)), 'no import: model and push/fold again');
  } finally { clearUserCharts(); addUserCharts(saved); }
});
await test('U24-R', 'a GTO viewer\'s table: hero ringed green, villain blue, the action under the table and "20bb deep" make the spot', () => {
  // The rings, drawn on a dark table, next to a filled green square (a legend swatch: not a ring).
  const c = document.createElement('canvas'); c.width = 400; c.height = 200;
  const g = c.getContext('2d');
  g.fillStyle = '#0d3b47'; g.fillRect(0, 0, 400, 200);
  g.lineWidth = 3;
  g.strokeStyle = 'rgb(73,164,76)'; g.beginPath(); g.arc(60, 60, 22, 0, 2 * Math.PI); g.stroke();
  g.strokeStyle = 'rgb(73,171,216)'; g.beginPath(); g.arc(200, 60, 22, 0, 2 * Math.PI); g.stroke();
  g.fillStyle = 'rgb(73,164,76)'; g.fillRect(300, 40, 40, 40);
  const rings = seatRings(g.getImageData(0, 0, 400, 200), null);
  assert(rings.length === 2 && rings.find((r) => r.role === 'hero')?.x0 < 60 && rings.find((r) => r.role === 'villain')?.x0 > 150, `rings: ${JSON.stringify(rings)}`);
  assert(seatLabel('CO') === 'CO' && seatLabel('BU') === 'BTN' && seatLabel('x') === null, 'seat names in a ring');
  // The screenshot's text: the action under the table, the stack on the right.
  const f = spotFromText('CO raise2.0~\nRange Info\n20bb deep\nEdit Range\nFold 17.6%\nCall 60.3%');
  assert(f.stack === 20 && f.type !== 'open' && f.acts.length === 1 && f.acts[0].seat === 'CO' && f.acts[0].act === 'raise', `text: ${JSON.stringify(f)}`);
  const v = spotFromText('CO raise 2.0\nBB vs CO\n20bb deep');
  assert(v.type === 'bb' && v.seat === 'CO' && v.stack === 20, `title + action: ${JSON.stringify(v)}`);
  assert(spotFromText('BTN all-in 20\nBB vs BTN\n20bb deep').line === 'shove', 'the action under the table says all-in');
  const cases = [
    ['BB', 'CO', [{ seat: 'CO', act: 'raise' }], 'bb CO'],
    ['CO', 'LJ', [{ seat: 'LJ', act: 'raise' }], 'vs CO LJ open'],
    ['BB', 'BTN', [{ seat: 'BTN', act: 'allin' }], 'vs BB BTN shove'],
    ['CO', 'BTN', [{ seat: 'CO', act: 'raise' }, { seat: 'BTN', act: 'raise' }], 'vs CO BTN 3bet'],
    ['LJ', 'BTN', [{ seat: 'LJ', act: 'raise' }, { seat: 'BTN', act: 'allin' }], 'vs LJ BTN shove'],
    ['BB', 'SB', [{ seat: 'SB', act: 'limp' }, { seat: 'BB', act: 'raise' }, { seat: 'SB', act: 'raise' }], 'vs BB SB 3bet'],
    ['BTN', null, [], 'open BTN'],
  ];
  for (const [hero, villain, acts, want] of cases) {
    const s = spotFromTable(hero, villain, acts);
    const got = s && [s.type, s.seat, s.vs, s.line].filter(Boolean).join(' ');
    assert(got === want, `${hero} vs ${villain}: ${got}, attendu ${want}`);
  }
  assert(spotFromTable(null, 'CO') === null && spotFromTable('BB', null) === null, 'no hero, or the BB first in: no spot');
});
await test('U24-K', 'Leakfinder grades with the charts of the moment: a chart added or removed in Study changes the verdict at once', () => {
  const saved = getUserCharts();
  const F = Array(13).fill('FFFFFFFFFFFFF');
  const cases = [
    [{ h: 'k1', t: 't', c: 'KdQh', hp: 5, vp: 3, sc: 'VS', s: 15, o: '2', a: 'call' }, { type: 'vs', seat: 'BB', vs: 'BTN', line: 'shove', stack: 15, grid: F }],
    [{ h: 'k2', t: 't', c: 'AsKd', hp: 2, vp: 0, sc: 'VO', s: 25, o: '2', a: 'raise' }, { type: 'vs', seat: 'CO', vs: 'LJ', line: 'open', stack: 25, grid: F }],
    [{ h: 'k3', t: 't', c: 'AsAd', hp: 0, vp: 3, sc: 'V3', s: 30, o: '2', a: 'raise', r3: false }, { type: 'vs', seat: 'LJ', vs: 'BTN', line: '3bet', stack: 30, grid: F }],
    [{ h: 'k4', t: 't', c: 'AsAd', hp: 2, sc: 'RFI', s: 30, o: '2', a: 'raise' }, { type: 'open', seat: 'CO', stack: 30, grid: F }],
  ];
  const grade = (d) => analyzeDecisions([d]).spots[0]?.hands[0]?.grade;
  try {
    clearUserCharts();
    for (const [d, chart] of cases) {
      assert(grade(d) === 'best', `${d.sc} ${d.c}: best without a chart (${grade(d)})`);
      addUserCharts([chart]);
      assert(grade(d) === 'blunder', `${d.sc} ${d.c}: the all-fold chart makes it a blunder (${grade(d)})`);
      clearUserCharts();
      assert(grade(d) === 'best', `${d.sc} ${d.c}: best again once the chart is removed (${grade(d)})`);
    }
  } finally { clearUserCharts(); addUserCharts(saved); }
});

await test('D01', 'PokerStars summary: buy-in, players, prize pool, place, prize, re-entry', () => {
  const s = parseFile(PS_SUMMARY).summary;
  assert(s.tid === '111' && s.buyin === 5 && s.players === 100 && s.prizePool === 450, 'header fields');
  assert(s.place === 2 && s.prize === 60 && s.reentries === 1 && s.reentryCost === 5, 'result fields');
});
await test('D02', 'PokerStars hands: seats, hero cards, preflop actions, bounty', () => {
  const hh = parseFile(PS_HANDS).hands;
  assert(hh.tid === '111' && hh.hands.length === 2 && hh.hero === 'Hero', 'two hands, hero found');
  const [h1, h2] = hh.hands;
  assert(h1.bb === 20 && h1.cards === 'AhKd' && h1.pre.length === 11, 'hand 1 parsed');
  assert(h1.pre[9].allin === true && h1.pre[8].allin === false, 'all-in flag');
  assert(h2.bounty === 1.25, 'bounty collected');
});
await test('D03', 'decisions: 9-max seats map to Study seats and scenarios', () => {
  const [h1, h2] = parseFile(PS_HANDS).hands.hands;
  const d1 = extractDecisions(h1).decisions;
  assert(d1.length === 2, 'open then facing a 3-bet');
  assert(d1[0].sc === 'RFI' && POS[d1[0].hp] === 'CO' && d1[0].a === 'raise' && d1[0].s === 80, 'CO opens at 75bb (80 bucket)');
  assert(d1[1].sc === 'V3' && POS[d1[1].vp] === 'BB' && d1[1].a === 'allin', 'shoves over the BB 3-bet');
  const d2 = extractDecisions(h2).decisions;
  assert(d2.length === 1 && d2[0].sc === 'VS' && POS[d2[0].vp] === 'BTN' && d2[0].s === 10 && d2[0].a === 'call', 'BB calls a 10bb BTN shove');
});
await test('D04-X', 'leakfinder grades a hand with the chart of its exact stack (10 to 20bb)', () => {
  assert(stackBucket(13.2) === 13 && stackBucket(17.4) === 17 && stackBucket(22) === 20 && stackBucket(75) === 80, 'nearest Study depth');
  const d = (s, c, a) => ({ h: c + a + s, t: '1', sc: 'RFI', hp: 3, s, o: '2', a, c });
  const r = analyzeDecisions([d(13, 'Kh9d', 'raise'), d(13, 'Kh9d', 'allin'), d(12, 'Kh9d', 'allin'), d(12, 'Kh9d', 'raise'), d(17, 'AhKd', 'raise')]);
  const low = r.spots.find((s) => s.group === '≤15bb'), mid = r.spots.find((s) => s.group === '16–19bb');
  assert(low && mid && low.n === 4 && mid.n === 1, 'spots: 10-15bb together, 16-19bb apart');
  const g = Object.fromEntries(low.hands.map((x) => [x.d.h, x.grade]));
  assert(g.Kh9draise13 === 'best' && g.Kh9dallin13 !== 'best' && g.Kh9dallin12 === 'best' && g.Kh9draise12 !== 'best', `K9o on the BTN: raise at 13bb, all-in at 12bb (${JSON.stringify(g)})`);
});
await test('D04', 'leakfinder grades rebuilt spots', () => {
  const ds = parseFile(PS_HANDS).hands.hands.flatMap((x) => extractDecisions(x).decisions);
  const r = analyzeDecisions(ds);
  assert(r.covered === 3 && r.notCovered === 0, `all 3 decisions rebuilt (${r.covered}/${r.notCovered})`);
  const vs = r.spots.find((s) => s.sc === 'VS');
  assert(vs.hands[0].grade === 'best', 'QQ calling a 10bb shove is best');
});

await test('D05', 'hands keep their time; plain-language metric compares you with the target', () => {
  const hands = parseFile(PS_HANDS).hands.hands;
  assert(hands[1].at === '2026-10-19T01:40:00', `hand time ${hands[1].at}`);
  const ds = hands.flatMap((x) => extractDecisions(x).decisions);
  const vs = analyzeDecisions(ds).spots.find((s) => s.sc === 'VS');
  const m = keyMetric(vs);
  assert(m.label === 'Call du tapis' && m.you === 1 && m.target > 0.95 && m.dir === 'ok', `metric ${JSON.stringify(m)}`);
  const fake = { sc: 'VO', hero: 'BB', vill: 'BTN', n: 10, you: { fold: 7, call: 3, raise: 0, allin: 0 }, gto: { fold: 4.5, call: 4.5, raise: 1, allin: 0 } };
  const m2 = keyMetric(fake);
  assert(m2.label === 'Défense' && Math.abs(m2.you - 0.3) < 1e-9 && Math.abs(m2.target - 0.55) < 1e-9 && m2.dir === 'low' && /couches trop souvent/.test(m2.tip), 'BB defends 30% vs 55% target: not enough');
});
await test('D06', 'a Practice spot gets the same key as the tournament spot', () => {
  let st = foldTo(initialState({ stack: 50, open: '2.5' }), 3);
  assert(practiceSpotKey(st) === spotKey('RFI', 'BTN', '', 50), 'BTN first in at 50bb');
  st = foldTo(act(st, 'raise'), 5);
  assert(practiceSpotKey(st) === spotKey('VO', 'BB', 'BTN', 50), `BB vs BTN open: ${practiceSpotKey(st)}`);
  assert(practiceSpotKey(st) === 'VO|BB|BTN|50–80bb', 'key format');
});
await test('D07', 'live action: only tournament hands played after the training count', () => {
  const ds = parseFile(PS_HANDS).hands.hands.flatMap((x) => extractDecisions(x).decisions);
  const key = spotKey('VS', 'BB', 'BTN', 10);
  const sess = (t) => [{ id: 's1', startedAt: t, decisions: [{ t, spot: key, score: 1, grade: 'best', street: 'Preflop' }] }];
  const before = liveAction(sess('2026-10-19T00:30:00'), ds, [])[0];
  assert(before.after.n === 1 && before.before.n === 0 && before.status === 'thin', `trained before the hand: ${before.status}`);
  const later = liveAction(sess('2026-10-19T02:00:00'), ds, [])[0];
  assert(later.after.n === 0 && later.before.n === 1 && later.status === 'waiting', `trained after the hand: ${later.status}`);
});

// Two more hands: an all-in on the flop that loses (AA vs a runner-runner king), and a fold in the BB to a BTN steal.
const PS_HANDS2 = `PokerStars Hand #2001: Tournament #333, €4.50+€0.50 EUR Hold'em No Limit - Level II (50/100) - 2026/10/20 21:00:00 CET [2026/10/20 15:00:00 ET]
Table '333 1' 6-max Seat #3 is the button
Seat 1: V1 (5000 in chips)
Seat 2: V2 (5000 in chips)
Seat 3: Hero (3000 in chips)
Seat 4: V4 (5000 in chips)
Seat 5: V5 (5000 in chips)
Seat 6: V6 (5000 in chips)
V1: posts the ante 10
V2: posts the ante 10
Hero: posts the ante 10
V4: posts the ante 10
V5: posts the ante 10
V6: posts the ante 10
V4: posts small blind 50
V5: posts big blind 100
*** HOLE CARDS ***
Dealt to Hero [Ah Ad]
V6: folds
V1: folds
V2: folds
Hero: raises 150 to 250
V4: folds
V5: calls 150
*** FLOP *** [Kc 7d 2s]
V5: bets 300
Hero: raises 2440 to 2740 and is all-in
V5: calls 2440
*** TURN *** [Kc 7d 2s] [Kd]
*** RIVER *** [Kc 7d 2s Kd] [Ks]
*** SHOW DOWN ***
V5: shows [Kh 9h] (four of a kind, Kings)
Hero: shows [Ah Ad] (a full house, Kings full of Aces)
V5 collected 6090 from pot
*** SUMMARY ***
Total pot 6090 | Rake 0

PokerStars Hand #2002: Tournament #333, €4.50+€0.50 EUR Hold'em No Limit - Level II (50/100) - 2026/10/20 21:02:00 CET [2026/10/20 15:02:00 ET]
Table '333 1' 6-max Seat #4 is the button
Seat 1: V1 (5000 in chips)
Seat 2: V2 (5000 in chips)
Seat 4: V4 (5000 in chips)
Seat 5: V5 (5000 in chips)
Seat 6: Hero (3000 in chips)
V5: posts small blind 50
Hero: posts big blind 100
*** HOLE CARDS ***
Dealt to Hero [7c 2d]
V1: folds
V2: folds
V4: raises 150 to 250
V5: folds
Hero: folds
Uncalled bet (150) returned to V4
V4 collected 250 from pot
*** SUMMARY ***
Total pot 250 | Rake 0
`;
await test('D08', 'full hand parse: streets, board, antes, uncalled bet, collected, showdown', () => {
  const [a, b] = parseFile(PS_HANDS2).hands.hands;
  assert(a.streets.map((s) => s.length).join() === '6,3,0,0', `streets ${a.streets.map((s) => s.length)}`);
  assert(a.board.join(' ') === 'Kc 7d 2s Kd Ks' && a.showdown && a.shown.V5 === 'Kh9h' && a.collected.V5 === 6090, 'board, showdown, collected');
  assert(a.posts.filter((p) => p.kind === 'ante').length === 6, 'antes');
  assert(b.returned.V4 === 150 && b.collected.V4 === 250 && !b.showdown, 'uncalled bet back');
  const c = contributions(a);
  assert(c.Hero === 3000 && c.V5 === 3000 && c.V4 === 60, `contributions ${JSON.stringify(c)}`);
});
await test('D09', 'result in bb and all-in EV: AA all-in on the flop loses but is ahead in EV', () => {
  const [a, b] = parseFile(PS_HANDS2).hands.hands;
  const r = handResult(a);
  assert(r.net === -30 && r.sd, `net ${r.net}`);
  const eq = equityShare([parseCard('Ah'), parseCard('Ad')], [[parseCard('Kh'), parseCard('9h')]], ['Kc', '7d', '2s'].map(parseCard));
  near(eq, 808 / 990, 0.001, 'AA vs K9 on K72: 808 of 990 runouts');
  near(r.ev, (eq * 6090 - 3000) / 100, 0.01, 'EV = equity × pot − invested');
  const rb = handResult(b);
  assert(rb.net === -1 && rb.ev === -1 && !rb.sd, 'BB fold loses 1bb, no showdown');
  const tot = handTotals([handRecord(a), handRecord(b)]);
  assert(tot.hands === 2 && Math.abs(tot.nsd - -1) < 1e-9 && Math.abs(tot.sd - -30) < 1e-9 && tot.luck < 0 && tot.runBetter > 0.5, 'totals: unlucky');
});
await test('D09-H2', 'no "Uncalled bet" line (Winamax): the uncalled part still comes back; busts are seen', () => {
  const [a, b] = parseFile(PS_HANDS2).hands.hands;
  const b2 = parseFile(PS_HANDS2.replace(/^Uncalled bet.*\r?\n/m, '')).hands.hands[1];
  assert(!Object.keys(b2.returned).length, 'no returned line');
  const c = contributions(b), c2 = contributions(b2);
  assert(Object.keys(c).every((n) => Math.abs(c[n] - (c2[n] || 0)) < 1e-9), `same contributions: ${JSON.stringify(c)} vs ${JSON.stringify(c2)}`);
  assert(handResult(b2).net === handResult(b).net, 'same result');
  const a2 = parseFile(PS_HANDS2.replace(/^Uncalled bet.*\r?\n/m, '')).hands.hands[0];
  assert(contributions(a2).Hero === 3000, 'an all-in that was called stays whole');
  assert(heroBusted(a) && !heroBusted(b), 'hero busted in hand 1 only');
});
await test('D10', 'HUD counters: RFI and steal from the BTN, fold in the BB to a steal', () => {
  const [a, b] = parseFile(PS_HANDS2).hands.hands;
  const fa = handFlags(a), fb = handFlags(b);
  assert(fa.VPIP === 1 && fa.PFR === 1 && fa.RFI === 1 && fa.ATS === 1 && !('CB' in fa), `hand 1 ${JSON.stringify(fa)}`);
  assert(fa.WTSD === 1 && fa.WSD === 0 && fa.WWSF === 0 && fa.ag === 1, 'showdown counters');
  assert(fb.VPIP === 0 && fb.FBS === 1 && fb.B3S === 0 && !('RFI' in fb), `hand 2 ${JSON.stringify(fb)}`);
  const t = hudTotals([handRecord(a), handRecord(b)]);
  assert(t.VPIP.opp === 2 && t.VPIP.hit === 1 && t.FBS.hit === 1, 'totals');
});
await test('D20', 'opponent profiles: counters, shown hand, pair rank, tête-à-tête, no double count', () => {
  const [a, b] = parseFile(PS_HANDS2).hands.hands;
  const f5 = playerFlags(a, 'V5');
  assert(f5.VPIP === 1 && f5.PFR === 0 && f5.CC === 1 && f5.DONK === 1 && f5.WTSD === 1 && f5.WSD === 1 && f5.ag === 1 && f5.ca === 1, `V5 ${JSON.stringify(f5)}`);
  assert(madeHand('Kh9h', ['Kc', '7d', '2s']) === 'P1' && madeHand('7c7s', ['Kc', '9d', '8s', '3h', '2d']) === 'P4' && madeHand('Qh8c', ['Kc', 'Qd', '8s']) === '2P', 'pairs');
  assert(madeHand('5h4c', ['Kc', 'Kd', '9s', '9h', '2d']) === 'A' && madeHand('AhAd', ['Kc', '7d', '2s']) === 'OP' && madeHand('9h8h', ['Th', '7d', '6s']) === 'M', 'air, overpair, straight');
  const rec = addHands(addHands({ ids: [], p: {} }, [a, b], ['Hero']), [a], ['Hero']);
  const v5 = rec.p.V5;
  assert(v5.n === 2 && v5.hu === 1 && v5.net < 0 && v5.sd.length === 1 && !rec.p.Hero, `V5 record ${JSON.stringify({ ...v5, c: null })}`);
  assert(v5.sd[0].m === 'M' && v5.sd[0].l[0] === 'call' && v5.sd[0].l[1] === 'BC', `shown hand ${JSON.stringify(v5.sd[0])}`);
  assert(lineSentence(['call', 'XC', 'XC', 'XC']) === 'check-call au flop, au turn et à la river', lineSentence(['call', 'XC', 'XC', 'XC']));
  const station = { n: 60, hu: 0, net: 0, ag: 2, ca: 20, c: { VPIP: [60, 30], PFR: [60, 4], FRB: [6, 1] }, sd: [
    { c: '7c7s', b: 'Kc9d8s3h2d', l: ['call', 'XC', 'XC', 'XC'], m: 'P4' }, { c: 'Qh5h', b: 'Kc9dQs3h2d', l: ['call', 'XC', 'XC', 'XC'], m: 'P2' }] };
  const r = readPlayer(station);
  assert(r.type === 'station' && r.reads.some((x) => /river avec des mains faibles/.test(x.text) && x.ex.m === 'P4') && r.tips.some((t) => /ne bluffe pas/.test(t)), JSON.stringify(r));
});
const share = (node, type) => { const o = overallFreqs(node); return node.actions.reduce((a, x, k) => a + (x.type === type ? o.freqs[k] : 0), 0); };
// A 4.5bb open: no chart of the user's covers it, so the model's adjustments show.
const bbVsBtn = (cfg) => { let st = foldTo(initialState({ stack: 30, open: '4.5', ...cfg }), 3); st = foldTo(act(st, 'raise'), 5); return analyze(st); };
await test('U25', 'KO widens the BB defence, the final table tightens it', () => {
  const base = 1 - share(bbVsBtn({}), 'fold');
  const ko = 1 - share(bbVsBtn({ ko: true }), 'fold');
  const ft = 1 - share(bbVsBtn({ stage: 'ft' }), 'fold');
  assert(ko > base + 0.02 && ft < base - 0.02, `defend: base ${base.toFixed(3)}, KO ${ko.toFixed(3)}, final table ${ft.toFixed(3)}`);
});
await test('U26', 'heads-up: SB (button) opens wide first, BB acts first after the flop', () => {
  let st = initialState({ stack: 40, open: '2.5', stage: 'hu' });
  assert(st.toAct === 4 && legalActions(st).find((a) => a.type === 'raise').to === 2.5, 'SB to act, opens 2.5');
  assert(share(analyze(st), 'fold') < 0.3, `SB folds ${share(analyze(st), 'fold').toFixed(2)}`);
  st = act(act(st, 'raise'), 'call');
  st = dealBoard(st, cs('2c7dKs'));
  assert(st.toAct === 5, 'BB first on the flop');
});
await test('U27', 'ICM equity (Malmuth-Harville): 3 players, checked by hand', () => {
  const eq = icmEquities([50, 30, 20], [50, 30, 20]);
  // P1: 1st 0.5, 2nd 0.3*(5/7)+0.2*(5/8) = 0.3393, 3rd 0.1607 -> 25 + 10.18 + 3.21
  near(eq[0], 38.393, 0.01, 'big stack');
  near(eq.reduce((a, b) => a + b, 0), 100, 1e-9, 'whole prize pool shared');
  const hu = icmEquities([1, 1], [60, 40]);
  assert(Math.abs(hu[0] - 50) < 1e-9 && Math.abs(hu[1] - 50) < 1e-9, 'equal stacks heads-up');
});
await test('U28', 'bubble factor: 1 heads-up and winner-takes-all, above 1 on the bubble', () => {
  near(bubbleFactor([20, 20], [60, 40], 0, 1), 1, 1e-9, 'heads-up');
  near(bubbleFactor([10, 20, 30], [100], 0, 2), 1, 1e-9, 'winner takes all');
  const bubble = bubbleFactor([20, 20, 20, 20], [50, 30, 20], 0, 1);
  assert(bubble > 1.3, `4 left, 3 paid: BF ${bubble.toFixed(2)}`);
  near(requiredEquity(1.5), 0.6, 1e-9, 'BF 1.5 needs 60% to call');
  assert(rangeScale({ stage: '100', bf: 2 }) < rangeScale({ stage: '100' }) - 0.3, 'a custom BF of 2 tightens the ranges');
});
await test('U29', 'multiway: an open and two cold-calls see a 3-way flop with a sensible equity', () => {
  let st = initialState({ stack: 40, open: '2.5', multiway: true });
  st = act(st, 'raise'); // LJ opens
  st = act(st, 'call'); // HJ calls
  st = act(st, 'fold'); // CO
  st = act(st, 'call'); // BTN calls
  st = act(act(st, 'fold'), 'fold'); // blinds fold
  assert(st.needBoard === 3 && alive(st).length === 3, `3 players on the flop (${alive(st).map((p) => POS[p])})`);
  st = dealBoard(st, cs('Kd8s3c'));
  const node = analyze(st);
  const avg = weightedMean(node.equity(st.toAct), node.ranges[st.toAct]);
  assert(node.actions.length >= 2 && avg > 0.2 && avg < 0.5, `3-way equity ${avg.toFixed(3)}`);
  assert(!isIP(st, st.toAct), 'first to act is out of position');
});
await test('U29b', 'multiway: after an open and a 3-bet the blinds still act; heads-up spots keep their key', () => {
  const cfg = { stack: 50, open: '2.5', multiway: true };
  let st = initialState(cfg);
  st = act(act(act(st, 'raise'), 'fold'), 'fold'); // LJ opens, HJ and CO fold
  st = act(st, 'raise'); // BTN 3-bets
  assert(st.toAct === 4, `SB to act after the 3-bet (got ${POS[st.toAct]})`);
  st = act(st, 'fold');
  assert(st.toAct === 5, 'then the BB');
  assert(stateKey(st).includes('/mw'), 'a pot the heads-up engine would have closed is marked multiway');
  // BTN open, SB folds, BB calls: nobody else was in, same node as heads-up.
  let a = foldTo(initialState(cfg), 3), b = foldTo(initialState({ stack: 50, open: '2.5' }), 3);
  for (const t of ['raise', 'fold', 'call']) { a = act(a, t); b = act(b, t); }
  assert(stateKey(a) === stateKey(b), 'BTN vs BB: same key with and without multiway');
});
await test('U30', 'levels and the daily streak', () => {
  assert(levelOf(0).n === 1 && levelOf(250).n === 3 && levelOf(7500).name === 'Légende', 'levels');
  assert(levelOf(10600).n === 11 && levelOf(10600).name === 'Légende 2', 'after the last level');
  near(levelOf(175).pct, 0.5, 1e-9, 'halfway from 100 to 250');
  const d = (k) => { const x = new Date(2026, 9, 30 - k); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const p = { days: { [d(1)]: 30, [d(2)]: 25, [d(3)]: 10, [d(0)]: 3 } };
  assert(streakOf(p, new Date(2026, 9, 30)) === 2, 'yesterday and the day before count, today not yet');
});
await test('U31', '50bb charts: opens and every BB spot follow the user charts', () => {
  const cfg = { stack: 50, open: '2.5' };
  const f = (st, name) => {
    const n = analyze(st);
    const fr = comboFreqs(n, CLASS_BY_NAME[name].combos[0]);
    return Object.fromEntries(n.actions.map((a, k) => [a.type, fr[k]]));
  };
  assert(f(foldTo(initialState(cfg), 0), 'A9o').raise < 0.5 && f(foldTo(initialState(), 0), 'A9o').fold === 1, 'LJ A9o is Loosifie at 50bb, a fold at 100bb');
  assert(f(foldTo(initialState(cfg), 4), 'K6o').raise === 1, 'SB raises K6o at 50bb');
  const vsOpen = (p) => foldTo(act(foldTo(initialState(cfg), p), 'raise'), 5);
  assert(f(vsOpen(0), 'K7s').raise === 1 && f(vsOpen(0), 'AQs').call === 1, 'BB vs LJ: K7s 3bet light, AQs call');
  assert(f(vsOpen(3), 'A2o').raise === 1 && f(vsOpen(3), 'T5o').fold === 1, 'BB vs BTN: A2o 3bet light, T5o fold');
  assert(f(vsOpen(4), 'Q7o').raise === 1 && f(vsOpen(4), '83s').fold === 1, 'BB vs SB: Q7o 3bet, 83s fold');
  let st = act(foldTo(initialState(cfg), 4), 'call'); // SB limps
  assert(f(st, 'Q2o').raise === 1 && f(st, 'K5s').check === 1, 'BB vs limp: Q2o raise, K5s check');
  st = act(act(st, 'raise'), 'raise'); // BB raises 3.5, SB re-raises
  assert(f(st, 'AKs').allin === 1 && f(st, 'AA').call === 1 && f(st, 'KTo').fold === 1, 'vs limp-reraise: AKs shove, AA call, KTo fold');
  assert(f(foldTo(act(foldTo(initialState({ ...cfg, stack: 100 }), 3), 'raise'), 5), 'K4o').raise !== 1, 'no 50bb chart at 100bb');
});
await test('U37', '25bb and 20bb charts: 2bb opens, SB 3bb, all-ins from the charts', () => {
  const f = (st, name) => {
    const n = analyze(st);
    const fr = comboFreqs(n, CLASS_BY_NAME[name].combos[0]);
    return Object.fromEntries(n.actions.map((a, k) => [a.type, fr[k]]));
  };
  const c25 = { stack: 25, open: '2' }, c20 = { stack: 20, open: '2' };
  assert(legalActions(foldTo(initialState(c25), 4)).find((a) => a.type === 'raise').to === 3, 'SB opens 3bb');
  assert(f(foldTo(initialState(c25), 0), 'K5s').raise < 0.5 && f(foldTo(initialState(c25), 0), 'A2s').raise > 0.5, 'LJ 25bb: K5s Loosifie, A2s Raise / Tightfie');
  assert(f(foldTo(initialState(c20), 3), 'A5s').allin === 1 && f(foldTo(initialState(c20), 3), 'AA').raise === 1, 'BTN 20bb: A5s shoves, AA raises');
  assert(f(foldTo(initialState(c20), 4), 'A9o').allin === 1 && f(foldTo(initialState(c20), 4), '72o').fold === 1, 'SB 20bb: A9o shoves, 72o folds');
  const vsOpen = (cfg, p) => foldTo(act(foldTo(initialState(cfg), p), 'raise'), 5);
  assert(f(vsOpen(c25, 0), 'AQo').allin === 1 && f(vsOpen(c25, 0), 'AA').raise === 1 && f(vsOpen(c25, 0), 'A3o').raise === 1, 'BB vs LJ 25bb: AQo all-in, AA 3bet, A3o 3bet light');
  assert(f(vsOpen(c25, 3), 'K6s').allin === 1 && f(vsOpen(c25, 3), '94o').fold === 1, 'BB vs BTN 25bb: K6s all-in, 94o fold');
  assert(f(vsOpen(c20, 1), 'AJs').allin === 1 && f(vsOpen(c20, 1), 'JJ').allin === 1, 'BB vs HJ 20bb: AJs and JJ all-in');
  let st = act(foldTo(initialState(c25), 4), 'call'); // SB limps
  assert(f(st, '55').allin === 1 && f(st, 'K2o').check === 1 && f(st, 'T5o').raise === 1, 'BB vs limp 25bb: 55 all-in, K2o check, T5o raise');
  st = act(st, 'raise'); // BB raises to 3
  assert(f(act(st, 'raise'), 'AKs').allin === 1 && f(act(st, 'raise'), 'KK').call === 1, 'vs limp-reraise 25bb: AKs all-in, KK call');
  assert(f(act(st, 'allin'), 'AA').call === 1 && f(act(st, 'allin'), 'A6s').fold === 1, 'vs limp-shove 25bb: AA call, A6s fold');
  assert(f(vsOpen({ stack: 25, open: '2.5' }, 0), 'AQo').allin === 1, 'a 2.5bb open plays the same 25bb BB chart');
  assert(f(vsOpen({ stack: 50, open: '2' }, 0), 'K7s').raise === 1, 'a 2bb open plays the same 50bb BB chart');
});
await test('U49', '100bb BTN vs an LJ or HJ open: your charts, for a 2 or 2.5bb open', () => {
  const f = (st, name) => {
    const n = analyze(st);
    const fr = comboFreqs(n, CLASS_BY_NAME[name].combos[0]);
    return Object.fromEntries(n.actions.map((a, k) => [a.type, fr[k]]));
  };
  for (const open of ['2', '2.5']) {
    const vs = (o) => foldTo(act(foldTo(initialState({ stack: 100, open }), o), 'raise'), 3);
    assert(bbChart(vs(0))?.title === 'BTN vs open LJ' && bbChart(vs(1))?.title === 'BTN vs open HJ', 'chart titles, open ' + open);
    const lj = f(vs(0), 'AQo'), hj = f(vs(1), 'AQo');
    assert(Math.abs(lj.raise - 0.5) < 1e-9 && Math.abs(lj.call - 0.5) < 1e-9 && hj.call === 1, 'AQo: 3bet/call vs LJ, call vs HJ');
    assert(f(vs(0), 'A5s').raise === 1 && f(vs(0), '22').call === 1 && f(vs(0), 'K5s').fold === 1, 'A5s 3bet light, 22 call, K5s fold');
  }
  assert(!bbChart(foldTo(act(foldTo(initialState(), 2), 'raise'), 3)), 'no BTN vs CO chart');
  assert(!bbChart(foldTo(act(foldTo(initialState({ stack: 50, open: '2.5' }), 0), 'raise'), 3)), 'no BTN chart at 50bb');
});
await test('U38', 'between chart depths the two charts are blended hand by hand', () => {
  const f = (st, name) => {
    const n = analyze(st);
    const fr = comboFreqs(n, CLASS_BY_NAME[name].combos[0]);
    return Object.fromEntries(n.actions.map((a, k) => [a.type, fr[k]]));
  };
  const lj = (stack) => f(foldTo(initialState({ stack, open: '2.5' }), 0), 'A9o').raise;
  assert(Math.abs(lj(30) - (0.8 * 0.925 + 0.2 * 0.15)) < 0.01, 'LJ A9o at 30bb: 80% the 25bb Raise / Tightfie, 20% the 50bb Loosifie');
  assert(lj(30) > lj(40) && lj(40) > lj(50), 'A9o opens less as stacks get deeper');
  const bb = f(foldTo(act(foldTo(initialState({ stack: 40, open: '2.5' }), 3), 'raise'), 5), 'AJs');
  assert(Math.abs(bb.allin - 0.4) < 0.01 && Math.abs(bb.raise - 0.6) < 0.01, 'BB vs BTN 40bb: AJs all-in 40% (25bb chart), 3bet 60% (50bb chart)');
  assert(f(foldTo(initialState({ stack: 70, open: '2.5' }), 0), 'A9o').raise < 0.15, 'LJ A9o at 70bb leans to the 100bb fold');
});
await test('D11', 'leakfinder: real opens and SB limps are graded with your BB charts', () => {
  const vsSB = spotState({ sc: 'VO', hp: 5, vp: 4, s: 25, o: '2.5', c: 'AsKd' }); // SB opened 3bb at 25bb
  assert(vsSB.cfg.open === '2' && bbChart(vsSB)?.title === 'BB vs open SB', 'a 3bb SB open at 25bb uses the 25bb chart');
  const vsCO = spotState({ sc: 'VO', hp: 5, vp: 2, s: 50, o: '2', c: 'AsKd' }); // CO opened 2.2bb at 50bb
  assert(vsCO.cfg.open === '2.5' && bbChart(vsCO)?.title === 'BB vs open CO', 'a 2.2bb open at 50bb uses the 50bb chart');
  const limp = spotState({ sc: 'VL', hp: 5, lp: [4], s: 25, o: 'limp', c: 'AsKd' });
  assert(bbChart(limp)?.title === 'BB vs limp SB', 'BB vs an SB limp uses the limp chart');
  assert(spotState({ sc: 'VL', hp: 3, lp: [0], s: 25, o: 'limp', c: 'AsKd' }).cfg.open === 'limp', 'other limps keep the limp config');
});
await test('U39', 'river solver: textbook bluff-catching equilibrium, then Study follows the solution', () => {
  let st = foldTo(initialState({ stack: 100, open: '2.5', ante: 0 }), 3); // textbook numbers, no dead money
  st = foldTo(act(st, 'raise'), 5);
  st = act(st, 'call');
  const b = ['As', 'Kd', '7c', '4h', '2s'].map(parseCard);
  st = act(act(dealBoard(st, b.slice(0, 3)), 'check'), 'check');
  st = act(act(dealBoard(st, [b[3]]), 'check'), 'check');
  st = dealBoard(st, [b[4]]);
  const r = POS.map(() => new Float32Array(1326));
  for (const i of CLASS_BY_NAME.QQ.combos) r[5][i] = 1; // BB: bluff-catchers only
  for (const i of [...CLASS_BY_NAME.KK.combos, ...CLASS_BY_NAME.JTs.combos]) r[3][i] = 1; // BTN: nuts or air
  const res = solve(st, r, { target: 0.05, maxIters: 3000 });
  assert(res.exploitability < 0.1, 'converges: ' + res.exploitability);
  const node = (k) => res.nodes.find((n) => n.key === k);
  const ipKey = stateKey(act(st, 'check'));
  const ip = node(ipKey);
  const big = ip.actions.findIndex((a) => a === 'R4.1');
  const jt = CLASS_BY_NAME.JTs.combos[0], qq = CLASS_BY_NAME.QQ.combos[0];
  const bluffs = 4 * ip.freqs[big][jt], ratio = bluffs / (3 + bluffs);
  assert(Math.abs(ratio - 4.1 / (5.5 + 2 * 4.1)) < 0.02, 'bluff share of a 75% bet = B/(P+2B): ' + ratio);
  const facing = node(ipKey + '|BTN:R4.1');
  const callF = facing.freqs[facing.actions.indexOf('C')][qq];
  assert(Math.abs(callF - 5.5 / 9.6) < 0.02, 'QQ calls P/(P+B): ' + callF);
  addSolution(res, 3);
  const n = analyze(act(st, 'check'));
  assert(n.solved && Math.abs(n.freqs[big][jt] - ip.freqs[big][jt]) < 1e-6, 'Study node uses the solution');
});
await test('U40', 'turn solver: the parallel solver matches the single-thread one', async () => {
  let st = foldTo(initialState({ stack: 100, open: '2.5' }), 3);
  st = foldTo(act(st, 'raise'), 5);
  st = act(st, 'call');
  const b = ['Ks', '7h', '2d', '9c'].map(parseCard);
  st = act(act(dealBoard(st, b.slice(0, 3)), 'check'), 'check');
  st = dealBoard(st, [b[3]]);
  const ranges = rangesOf(st);
  const one = createSolver(st, ranges);
  one.run(2);
  const par = await createParallelSolver(st, ranges, 3);
  await par.run(2);
  const [e1, e2] = [one.exploitability(), await par.exploitability()];
  par.close();
  assert(Math.abs(e1 - e2) < 1e-6 * e1, 'same exploitability: ' + e1 + ' vs ' + e2);
});
await test('U41', 'push/fold Nash at 10bb with a BB ante: SB shoves about 61%, BB calls about 54%; Study and Practice use it', () => {
  const nash = pushFoldNash(10);
  const sb = comboShare(nash.push[4]), bb = comboShare(nash.call[4][5]);
  assert(Math.abs(sb - 0.61) < 0.02 && Math.abs(bb - 0.54) < 0.02, 'SB ' + sb + ', BB ' + bb);
  assert(comboShare(nash.push[0]) < comboShare(nash.push[3]), 'LJ shoves tighter than the BTN');
  const n = analyze(foldTo(initialState({ stack: 10, open: '2.5' }), 4));
  const f = comboFreqs(n, CLASS_BY_NAME.K2o.combos[0]);
  assert(f[n.actions.findIndex((a) => a.type === 'allin')] === 1, 'SB shoves K2o at 10bb');
  assert(!pushFoldSpot(foldTo(initialState({ stack: 10, open: '2.5', ko: true }), 4)), 'KO keeps the model');
});
await test('U50', 'node-locking: a locked node is played as set and the opponent adapts', async () => {
  let st = foldTo(initialState({ stack: 100, open: '2.5', ante: 0 }), 3);
  st = foldTo(act(st, 'raise'), 5);
  st = act(st, 'call');
  const b = ['As', 'Kd', '7c', '4h', '2s'].map(parseCard);
  st = act(act(dealBoard(st, b.slice(0, 3)), 'check'), 'check');
  st = act(act(dealBoard(st, [b[3]]), 'check'), 'check');
  st = dealBoard(st, [b[4]]);
  const r = POS.map(() => new Float32Array(1326));
  for (const i of CLASS_BY_NAME.QQ.combos) r[5][i] = 1;
  for (const i of [...CLASS_BY_NAME.KK.combos, ...CLASS_BY_NAME.JTs.combos]) r[3][i] = 1;
  // BTN over-bluffs: always bets 4.1 after BB checks (equilibrium bluffs 30% of the time).
  const ipSt = act(st, 'check'), ipKey = stateKey(ipSt);
  const acts = legalActions(ipSt).map(lockKey);
  const big = acts.indexOf('R4.1');
  const freqs = acts.map((_, k) => new Float32Array(1326).fill(k === big ? 1 : 0));
  const res = solve(st, r, { target: 0.05, maxIters: 3000, locks: { [ipKey]: { actions: acts, freqs } } });
  assert(res.exploitability < 0.1, 'converges with the lock: ' + res.exploitability);
  const node = (k) => res.nodes.find((n) => n.key === k);
  const jt = CLASS_BY_NAME.JTs.combos[0], qq = CLASS_BY_NAME.QQ.combos[0];
  assert(node(ipKey).freqs[big][jt] === 1, 'the locked node plays the lock');
  const facing = node(ipKey + '|BTN:R4.1');
  const callF = facing.freqs[facing.actions.indexOf('C')][qq];
  assert(callF > 0.99, 'QQ always calls an over-bluffer (57% at equilibrium): ' + callF);
  // Turn solve with a river lock: the river workers play it too.
  let tu = foldTo(initialState({ stack: 100, open: '2.5' }), 3);
  tu = foldTo(act(tu, 'raise'), 5);
  tu = act(tu, 'call');
  const tb = ['Ks', '7h', '2d', '9c'].map(parseCard);
  tu = act(act(dealBoard(tu, tb.slice(0, 3)), 'check'), 'check');
  tu = dealBoard(tu, [tb[3]]);
  const rv = dealBoard(act(act(tu, 'check'), 'check'), [parseCard('3s')]);
  const ra = legalActions(rv).map(lockKey);
  const locks = { [stateKey(rv)]: { actions: ra, freqs: ra.map((a) => new Float32Array(1326).fill(a === 'X' ? 1 : 0)) } };
  const ranges = rangesOf(tu);
  const one = createSolver(tu, ranges, { locks });
  one.run(2);
  const par = await createParallelSolver(tu, ranges, 3, { locks });
  await par.run(2);
  const [e1, e2] = [one.exploitability(), await par.exploitability()];
  const path = await par.path(stateKey(rv));
  par.close();
  assert(Math.abs(e1 - e2) < 1e-6 * e1, 'parallel = single-thread with a lock: ' + e1 + ' vs ' + e2);
  const last = path[path.length - 1];
  const live = (i) => ranges[5][i] > 0 && !COMBOS[i].some((c) => rv.board.includes(c));
  const xf = last.freqs[ra.indexOf('X')];
  assert(last.key === stateKey(rv) && xf.every((x, i) => !live(i) || x === 1), 'the river worker plays the lock');
});
await test('U42', 'flop solver: simplified turns, parallel matches single-thread, flop nodes only', async () => {
  let st = foldTo(initialState({ stack: 100, open: '2.5' }), 3);
  st = foldTo(act(st, 'raise'), 5);
  st = act(st, 'call');
  st = dealBoard(st, ['Ks', '7h', '2d'].map(parseCard));
  const ranges = rangesOf(st);
  const one = createSolver(st, ranges, { flop: true });
  one.run(1);
  const par = await createParallelSolver(st, ranges, 3, { flop: true });
  await par.run(1);
  const [e1, e2] = [one.exploitability(), await par.exploitability()];
  const path = await par.path(stateKey(act(dealBoard(act(act(st, 'check'), 'check'), [parseCard('9c')]), 'check')));
  par.close();
  assert(Math.abs(e1 - e2) < 1e-6 * e1, 'same exploitability: ' + e1 + ' vs ' + e2);
  assert(path.length === 2 && path.every((n) => !n.key.includes('/9c')), 'only the flop nodes come back: ' + path.length);
});
await test('U51', 'solver: an uncalled all-in excess goes back to the bettor (the BB, who paid the ante, has 1bb less)', () => {
  let st = foldTo(initialState({ stack: 8, open: '2' }), 3);
  st = foldTo(act(st, 'raise'), 5);
  st = act(st, 'call');
  const b = ['As', 'Kd', '7c', '4h', '2s'].map(parseCard);
  st = act(act(dealBoard(st, b.slice(0, 3)), 'check'), 'check');
  st = act(act(dealBoard(st, [b[3]]), 'check'), 'check');
  st = dealBoard(st, [b[4]]);
  const r = POS.map(() => new Float32Array(1326));
  for (const i of CLASS_BY_NAME.KK.combos) r[5][i] = 1; // BB always wins
  for (const i of CLASS_BY_NAME.JTs.combos) r[3][i] = 1;
  const facing = act(act(st, 'check'), 'allin');
  const P = pot(st), behind = remaining(st, 5);
  assert(remaining(st, 3) === behind + 1, 'the BTN covers by the ante: ' + remaining(st, 3) + ' vs ' + behind);
  const res = solve(st, r, { maxIters: 25 });
  const n = res.nodes.find((x) => x.key === stateKey(facing));
  const ev = n.evs[n.actions.indexOf('C')][CLASS_BY_NAME.KK.combos.find((i) => !COMBOS[i].includes(parseCard('Kd')))];
  near(ev, P + behind, 1e-3, 'BB wins the pot and the matched part only');
});
await test('U52', 'changing the charts or the open style drops the solutions computed with the old ranges', async () => {
  const { addNodes, solutionAt, solutionEpoch } = await import('./engine/solutions.js');
  const put = (at) => addNodes([{ key: 'k', actions: [], freqs: [], evs: [] }], {}, at);
  put();
  setOpenStyle('tight');
  const gone = !solutionAt('k');
  const old = solutionEpoch();
  put(old);
  clearUserCharts();
  const gone2 = !solutionAt('k');
  put(old); // a solve that started before the change
  const late = !solutionAt('k');
  setOpenStyle('standard');
  assert(gone && gone2 && late, [gone, gone2, late].join());
});
await test('U43', 'custom postflop raise: a 2.5x size joins the default 3x when facing a bet', () => {
  const cfg = { stack: 50, open: '2', players: { 5: { sizes: { raise: [2.5] } } } };
  let st = foldTo(initialState(cfg), 2);
  st = foldTo(act(st, 'raise'), 5);
  st = act(st, 'call');
  st = dealBoard(st, ['Qc', 'Js', '4d'].map(parseCard));
  st = act(act(st, 'check'), 'bet'); // BB checks, CO bets 1.8 (a third of the pot, ante included)
  const raises = legalActions(st).filter((a) => a.type === 'raise').map((a) => a.to);
  assert(raises.join() === '4.5,5.4', 'raises: ' + raises.join());
  const n = analyze(st);
  assert(n.freqs.length === n.actions.length && [...Array(1326).keys()].every((i) => Math.abs(n.actions.reduce((s, _, k) => s + n.freqs[k][i], 0) - 1) < 1e-4 || n.dead[COMBOS[i][0]] || n.dead[COMBOS[i][1]]), 'strategy sums to 1');
});
await test('D12', 'Winamax replayer: link to data path, hand parsed and replayed with its real sizes', () => {
  assert(handUrl(handIdFromLink('https://www.winamax.fr/replayer/replayer.html?2026-184462dccb944a7da17b5e034e9c621118d6aab18b5ef6f5c8f8c7746709afe7&lang=fr_FR')) === 'https://poker-assets.winamax.fr/replayer/hand/2026/18/44/184462dccb944a7da17b5e034e9c621118d6aab18b5ef6f5c8f8c7746709afe7', 'data URL');
  const hand = parseWinamaxHand(WINAMAX_HAND);
  assert(hand.hero === 'valuuebluuff' && hand.heroCards.join() === 'Td,Kd' && hand.bb === 300 && hand.ante === 35 && hand.ko, 'hero, blinds, KO');
  const rep = replayHand(hand);
  assert(rep.cfg.stack === 50 && !rep.unsupported, 'replayed at 50bb');
  const mine = rep.steps.filter((s) => s.hero).map((s) => POS[s.p] + ':' + s.act.type + (s.act.to ? s.act.to : ''));
  assert(/^BB:call,BB:check,BB:raise7.3,BB:bet15.6,BB:allin23.9/.test(mine.join()), 'hero line, the real antes in the pot: ' + mine.join());
});
await test('U32', 'play sessions: 10h windows keep a 17h-5h night together; ABI', () => {
  const t = (tid, startedAt, buyin) => ({ tid, startedAt, buyin });
  const list = [
    t('1', '2026-10-30T17:00:00', 5), t('2', '2026-10-30T23:30:00', 10), t('3', '2026-10-31T02:30:00', 3),
    t('4', '2026-10-31T17:05:00', 20), t('5', '2026-11-01T03:30:00', 2), { tid: '6' },
  ];
  const hands = [{ t: '3', at: '2026-10-31T05:00:00' }, { t: '7', at: '2026-10-31T06:00:00' }];
  const s = playSessions(list, hands);
  assert(s.map((x) => x.tours.map((y) => y.tid).join('')).join('|') === '5|4|123|6', s.map((x) => x.tours.map((y) => y.tid).join('')).join('|'));
  assert(new Date(s[2].end).getHours() === 5 && s[3].start === null, 'night ends at the last hand, no-date group last');
  near(abi(list.slice(0, 3)), 6, 1e-9, 'ABI (5+10+3)/3');
  assert(Number.isNaN(abi([])), 'no ABI without tournaments');
});
await test('U33', 'player profile: looseness widens or narrows a range, custom sizes add actions', () => {
  const btn = (players) => analyze(foldTo(initialState({ stack: 100, open: '2.5', stage: '100', players }), 3));
  const base = 1 - share(btn(), 'fold');
  const loose = 1 - share(btn({ 3: { loose: 100 } }), 'fold');
  const tight = 1 - share(btn({ 3: { loose: 0 } }), 'fold');
  near(loose, Math.min(1, base * 2), 0.01, `loose 100 doubles the opens (${base.toFixed(3)} -> ${loose.toFixed(3)})`);
  near(tight, base / 2, 0.01, `tight 0 halves them (${tight.toFixed(3)})`);
  const two = btn({ 3: { sizes: { 1: [3.5] } } });
  assert(two.actions.map((a) => a.type + (a.to || '')).join() === 'fold,raise2.5,raise3.5', 'added size next to the default');
  const AA = comboFreqs(two, CLASS_BY_NAME.AA.combos[0]), Q7 = comboFreqs(two, CLASS_BY_NAME.Q7s.combos[0]);
  assert(AA[2] === 1 && Q7[1] > 0.5, 'strong hands take the big size, weaker ones the small');
  near(1 - share(two, 'fold'), base, 1e-6, 'same opening range');
  const repl = btn({ 3: { sizes: { 1: [2.2] }, keep: { 1: false } } });
  assert(repl.actions.map((a) => a.type + (a.to || '')).join() === 'fold,raise2.2', 'replaced size');
  let st = act(foldTo(initialState({ stack: 100, open: '2.5', players: { 5: { sizes: { post: [1.5] } } } }), 3), 'raise');
  st = act(foldTo(st, 5), 'call');
  st = dealBoard(st, ['As', '7d', '2c'].map(parseCard));
  const n = analyze(st);
  assert(n.actions.length === 4 && n.actions[3].frac === 1.5, 'BB gets a 150% overbet postflop');
  const f = n.actions.map((_, k) => overallFreqs(n).freqs[k]);
  near(f.reduce((a, b) => a + b, 0), 1, 1e-6, 'frequencies sum to 1');
});
await test('U34', 'covering: matters in KO and ICM, not in chip EV', () => {
  const bb = (cfg) => { let st = foldTo(initialState({ stack: 30, open: '2.5', ...cfg }), 3); st = foldTo(act(st, 'raise'), 5); return 1 - share(analyze(st), 'fold'); };
  const ko = { ko: true, stage: '100' };
  const eq = bb(ko), big = bb({ ...ko, big: 5 }), short = bb({ ...ko, short: 5 });
  assert(big > eq + 0.01 && short < eq - 0.01, `KO defend: covering ${big.toFixed(3)}, equal ${eq.toFixed(3)}, covered ${short.toFixed(3)}`);
  const ft = { stage: 'ft' };
  assert(bb({ ...ft, big: 5 }) > bb({ ...ft, short: 5 }), 'final table: the covered player defends tighter');
  near(bb({ big: 5 }), bb({}), 1e-9, 'vanilla start: no difference');
});
await test('U45', 'leakfinder: thousands of decisions re-analyse at once, and a new open style still counts', () => {
  const dec = [];
  for (let i = 0; i < 3000; i++) {
    const [a, b] = COMBOS[i % 1326];
    dec.push({ sc: 'RFI', hp: i % 5, s: [100, 50, 30, 20, 15][i % 4], o: '2.5', a: 'fold', c: cardStr(a) + cardStr(b), t: 't', h: i });
  }
  const first = analyzeDecisions(dec);
  const t = performance.now();
  const again = analyzeDecisions(dec);
  assert(performance.now() - t < 300, `second run took ${Math.round(performance.now() - t)}ms`);
  assert(first.covered === 3000 && JSON.stringify(first.spots.map((s) => [s.key, s.score])) === JSON.stringify(again.spots.map((s) => [s.key, s.score])), 'same result');
  const n = analyze(foldTo(initialState({ stack: 100, open: '2.5', ko: false, stage: '100' }), 3));
  const fresh = (cls) => comboFreqs(n, CLASS_BY_NAME[cls].combos[0]);
  const hit = analyzeDecisions(dec.filter((d) => d.hp === 3)).spots.find((s) => s.key === spotKey('RFI', 'BTN', '', 100));
  const hand = hit.hands.find((x) => x.d.s === 100);
  assert(hand.freqs.join() === fresh(hand.cls).join(), 'same frequencies as the strategy');
  setOpenStyle('tight');
  const tight = analyzeDecisions(dec);
  setOpenStyle('standard');
  assert(JSON.stringify(tight.spots.map((s) => s.gto)) !== JSON.stringify(first.spots.map((s) => s.gto)), 'open style changes the analysis');
});
await test('U46', 'tournament: prizes add up, side pots conserve chips, ICM rises at the bubble, field reaches the end', () => {
  const lad = prizeLadder(100, 1000);
  near(lad.reduce((a, b) => a + b, 0), 1000, 1e-6, 'pool paid');
  assert(lad.length === 15 && lad[0] > lad[14], 'top 15% paid');
  // A short all-in (10) against two bigger stacks (40): main pot and side pot.
  const won = splitPots([10, 40, 40, 0, 0, 0], [9, 5, 7, null, null, null]);
  near(won[0], 30, 1e-9, 'short stack wins the main pot only');
  near(won[2], 60, 1e-9, 'best of the others wins the side pot');
  near(won.reduce((a, b) => a + b, 0), 90, 1e-9, 'chips conserved');
  // Everybody who put the last chips in folded: they go to the player still in.
  const fold = splitPots([1, 5, 0, 0, 0, 0], [9, null, null, null, null, null]);
  near(fold[0], 6, 1e-9, 'uncontested');
  const t = createTournament({ players: 18, hands: 40, ko: false });
  assert(fieldAt(t, 1) >= 17 && fieldAt(t, 40) === 2, 'field down to 2 on the last hand');
  const far = createTournament({ players: 1000, hands: 40, ko: false });
  far.left = 900;
  assert(heroBubbleFactor(far) < 1.05, 'far from the money: chip EV');
  const close = createTournament({ players: 18, hands: 40, ko: false });
  close.left = 4; close.table = close.table.slice(0, 3);
  assert(heroBubbleFactor(close) > 1.2, `3 paid, 4 left: ${heroBubbleFactor(close)}`);
});
await test('U47', 'tournament report: the note follows the decisions, categories sort strengths and leaks', () => {
  const d = (grade, score, tags, chosen = 'Raise 2', best = 'Raise 2', evLoss = 0) => ({ grade, score, tags, chosen, best, evLoss, hand: 'AKs', pos: 'BTN', street: 'Preflop' });
  const r = tournamentReport([d('best', 1, ['open']), d('best', 1, ['open']), d('best', 1, ['open']), d('blunder', -1, ['bb'], 'Fold', 'Call 1', 2), d('wrong', -0.3, ['bb'], 'Fold', 'Call 1', 1), d('best', 1, ['postflop'])]);
  near(r.note, 8.9, 0.1, 'note on 20');
  assert(r.level === 'Amateur' && r.strong[0].id === 'open' && r.weak[0].id === 'bb', 'level and categories');
  assert(r.weak[0].tight === 2 && r.worst[0].grade === 'blunder' && r.tight === 2 && r.loose === 0, 'too tight, worst first');
  assert(tournamentReport([]).level === null, 'no decision, no level');
});
await test('U48', 'big blind ante: in the pot, out of the BB stack, won by the main pot, never bet back', () => {
  const st0 = initialState({ stack: 50, open: '2.5', ko: false, stage: '100' });
  near(pot(st0), 2.5, 1e-9, 'SB + BB + ante');
  assert(remaining(st0, 5) === 48 && remaining(st0, 4) === 49.5, 'the ante comes out of the BB stack');
  const key = stateKey(st0);
  assert(key !== stateKey(initialState({ stack: 50, open: '2.5', ko: false, stage: '100', ante: 0 })), 'ante in the node key');
  // SB limps and wins against the BB: 1 + 1 + ante.
  near(splitPots([0, 0, 0, 0, 1, 1], [null, null, null, null, 9, 5], 1)[4], 3, 1e-9, 'main pot takes the ante');
  // A real hand: the BB loses blind and ante to a raise, chips stay conserved.
  const t = createTournament({ players: 6, hands: 10, ko: false });
  const deal = nextHand(t);
  const chips = () => t.hero.chips + t.table.reduce((a, o) => a + o.chips, 0);
  const before = chips();
  let st = foldTo(initialState(deal.cfg), 3);
  st = applyAction(st, legalActions(st).find((a) => a.type === 'raise'));
  st = foldTo(st, 5);
  st = applyAction(st, legalActions(st).find((a) => a.type === 'fold'));
  settleHand(t, st, deal, Array(6).fill([0, 1]), [2, 3, 4, 5, 6]);
  near(chips(), before, 1e-6, 'chips conserved');
});
await test('U44', 'off-strategy line (BTN min-raise at 15bb): flagged, range never empty, no NaN', () => {
  let st = foldTo(initialState({ stack: 15, open: '2.5', ko: false, stage: '100', multiway: false }), 3);
  st = applyAction(st, legalActions(st).find((a) => a.type === 'raise'));
  st = foldTo(st, 5);
  st = applyAction(st, legalActions(st).find((a) => a.type === 'call'));
  assert(!liveLine(st), '15bb BTN min-raise is not a line the strategy plays');
  st = dealBoard(st, ['6h', 'Qh', '6c'].map(parseCard));
  assert(rangeCombos(rangesOf(st)[3]) > 1, 'BTN keeps a range');
  const f = comboFreqs(analyze(st), comboIndex(parseCard('Ac'), parseCard('Ad')));
  assert(f.every(Number.isFinite) && Math.abs(f.reduce((a, b) => a + b, 0) - 1) < 1e-3, `freqs: ${f.join(',')}`);
  let ok = foldTo(initialState({ stack: 100, open: '2.5', ko: false, stage: '100', multiway: false }), 3);
  ok = applyAction(ok, legalActions(ok).find((a) => a.type === 'raise'));
  assert(liveLine(ok), '100bb BTN open is played');
});
await test('U35', 'difficulty: Facile groups actions, GTO max only accepts the RNG action', () => {
  // A 3-bet node with exact sizes: find a hand that mixes call and 3-bet.
  let st = foldTo(initialState({ stack: 100, open: '2.5' }), 2);
  st = foldTo(act(st, 'raise'), 5);
  const n = analyze(st);
  const iC = n.actions.findIndex((a) => a.type === 'call'), iR = n.actions.findIndex((a) => a.type === 'raise');
  const i = [...Array(1326).keys()].find((c) => n.ranges[5][c] > 0 && comboFreqs(n, c)[iC] > 0.25 && comboFreqs(n, c)[iR] > 0.25);
  assert(i != null, 'a mixed call / 3-bet hand exists');
  const f = comboFreqs(n, i);
  const minor = f[iC] < f[iR] ? iC : iR;
  assert(gradeDecision(n, i, minor, null, 'off', 'medium').grade === 'correct', 'Moyen: the less played action is correct');
  const roll = minor === iC ? 100 : 1; // a roll that lands on the other action
  const g = gradeDecision(n, i, minor, roll, 'high', 'gto');
  assert(g.bestK !== minor && g.grade === 'inaccuracy', `GTO max: off-RNG action is an inaccuracy (${g.grade})`);
  const fold = n.actions.findIndex((a) => a.type === 'fold');
  const easy = gradeDecision(n, CLASS_BY_NAME.AA.combos[0], iR, null, 'off', 'easy');
  assert(easy.grade === 'best', 'Facile: raising AA is best');
  assert(['wrong', 'blunder'].includes(gradeDecision(n, CLASS_BY_NAME.AA.combos[0], fold, null, 'off', 'easy').grade), 'Facile: folding AA is a mistake');
});
await test('U36', 'programme: slots take the most urgent spots in time order; random takes all', () => {
  const spots = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key }));
  const at = (d, h) => `2026-11-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00`;
  const now = new Date(at(2, 12)).getTime();
  const tr = { type: 'train' };
  const slots = [
    { id: 'late', start: at(4, 18), minutes: 120, ...tr }, { id: 'soon', start: at(3, 18), minutes: 60, ...tr },
    { id: 'rand', start: at(5, 18), minutes: 60, random: true, ...tr }, { id: 'old', start: at(1, 18), minutes: 60, ...tr }, { id: 'done', start: at(6, 18), minutes: 60, done: {}, ...tr },
    { id: 'grind', start: at(3, 20), minutes: 180, type: 'grind' },
  ];
  const p = planSlots(slots, spots, now);
  const keys = (id) => (p.get(id) || []).map((s) => s.key).join('');
  assert(keys('soon') === 'ab' && keys('late') === 'cdea' && keys('rand') === 'abcde', `${keys('soon')} ${keys('late')} ${keys('rand')}`);
  assert(!p.has('old') && !p.has('done') && !p.has('grind'), 'past, done and non-training slots are not planned');
  assert(overlaps(slots, new Date(at(4, 19)).getTime(), 60) && !overlaps(slots, new Date(at(4, 20)).getTime(), 60), 'overlap check');
  assert(overlaps(slots, new Date(`2026-11-04T17:30`).getTime(), 60) && !overlaps(slots, new Date(`2026-11-04T17:30`).getTime(), 30), 'half-hour overlap');
  assert(maxMinutes(slots, new Date(at(3, 19)).getTime()) === 60 && maxMinutes(slots, new Date(at(3, 23)).getTime()) === 60, 'longest slot: up to the next slot or midnight');
});
await test('U53', 'programme: worked hours count validated slots, per type and per Monday–Sunday week', () => {
  const slots = [
    { id: 'a', start: '2026-12-07T20:00', minutes: 180, type: 'grind', done: { minutes: 150 } }, // Monday
    { id: 'b', start: '2026-12-09T14:00', minutes: 60, type: 'study', done: {} }, // done without minutes: planned length
    { id: 'c', start: '2026-12-13T21:30', minutes: 90, type: 'grind', done: null }, // Sunday, not validated
    { id: 'd', start: '2026-12-14T10:00', minutes: 60, type: 'grind', done: { minutes: 60 } }, // next Monday
  ];
  const w = weekStart(new Date('2026-12-10T12:00').getTime());
  assert(w.getDay() === 1 && w.getDate() === 7 && w.getHours() === 0, `week starts Monday 7 (${w})`);
  const { by, total } = weekHours(slots, w);
  assert(total.done === 210 && total.planned === 330, `total ${total.done}/${total.planned}`);
  assert(by.grind.done === 150 && by.grind.planned === 270 && by.study.done === 60, JSON.stringify(by));
  const hist = weeksHistory(slots, weekStart(w, 1), 3);
  assert(hist.map((x) => x.total.done).join(',') === '0,210,60', hist.map((x) => x.total.done).join(','));
  assert(fmtHours(210) === '3h30' && fmtHours(60) === '1h' && fmtHours(15) === '0h15', 'hours label');
});
await test('U54', 'agenda: an .ics export is read (UTC, local zone, all day, folded lines, repeats, exceptions); slots go out as .ics and links', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:a', 'DTSTART:20261210T180000Z', 'DTEND:20261210T193000Z', 'SUMMARY:Dentiste\\, Dr Mart', ' in', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:b', 'DTSTART;TZID=Europe/Paris:20261211T090000', 'DTEND;TZID=Europe/Paris:20261211T100000', 'SUMMARY:Réunion', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:c', 'DTSTART;VALUE=DATE:20261225', 'DTEND;VALUE=DATE:20261226', 'SUMMARY:Noël', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:d', 'DTSTART:20261207T070000Z', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4', 'EXDATE:20261209T070000Z', 'SUMMARY:Sport', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:e', 'DTSTART:20261212T100000Z', 'DTEND:20261212T110000Z', 'TRANSP:TRANSPARENT', 'SUMMARY:Libre', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:f', 'DTSTART:20261213T100000Z', 'DTEND:20261213T110000Z', 'STATUS:CANCELLED', 'SUMMARY:Annulé', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:g', 'DTSTART:20250101T100000Z', 'DTEND:20250101T110000Z', 'SUMMARY:Vieux', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const ev = parseICS(ics, { from: Date.UTC(2026, 10, 1), to: Date.UTC(2027, 0, 31) });
  const by = (t) => ev.filter((e) => e.title === t);
  assert(by('Dentiste, Dr Martin').length === 1 && by('Dentiste, Dr Martin')[0].start === Date.UTC(2026, 11, 10, 18) && by('Dentiste, Dr Martin')[0].end === Date.UTC(2026, 11, 10, 19, 30), 'UTC event, folded and escaped title');
  assert(by('Réunion')[0]?.start === new Date(2026, 11, 11, 9).getTime(), 'TZID time read as local time');
  assert(by('Noël')[0]?.allDay && by('Noël')[0].start === new Date(2026, 11, 25).getTime(), 'all-day event');
  const sport = by('Sport').map((e) => new Date(e.start).getUTCDate());
  assert(sport.join(',') === '7,14,16', `weekly repeat with COUNT and EXDATE (${sport})`);
  assert(!by('Libre').length && !by('Annulé').length && !by('Vieux').length, 'free, cancelled and out-of-range events left out');
  const slot = { id: 'x1', title: '🃏 Session; MTT, 6 tables', start: Date.UTC(2026, 11, 10, 19), end: Date.UTC(2026, 11, 10, 22, 30), note: 'Grind\nPlanifié' };
  const out = toICS([slot]);
  assert(/UID:x1@raisemypoker/.test(out) && /DTSTART:20261210T190000Z/.test(out) && out.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'ics written and folded');
  const back = parseICS(out, { from: Date.UTC(2026, 11, 1), to: Date.UTC(2026, 11, 31) });
  assert(back.length === 1 && back[0].title === slot.title && back[0].start === slot.start && back[0].end === slot.end, 'ics round trip');
  assert(googleLink(slot).includes('dates=20261210T190000Z%2F20261210T223000Z'), googleLink(slot));
  assert(outlookLink(slot).startsWith('https://outlook.live.com/') && outlookLink(slot).includes('startdt=2026-12-10T19%3A00%3A00.000Z') && outlookLink(slot, true).startsWith('https://outlook.office.com/'), outlookLink(slot));
});

// ---------- flows in the real app ----------
const frame = document.getElementById('frame');
const load = (hash) => new Promise((res) => { frame.onload = () => setTimeout(res, 300); frame.src = 'index.html?test=1&t=' + Date.now() + hash; });
const doc = () => frame.contentDocument;
const errors = [];
const byRole = (role, name) => [...doc().querySelectorAll(role === 'button' ? 'button, a.btn' : `[role="${role}"]`)]
  .find((el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent].some((s) => s && s.trim().startsWith(name)));
async function waitFor(fn, ms = 4000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(50); }
  throw new Error('timed out waiting');
}

await load('#/study');
frame.contentWindow.addEventListener('error', (e) => errors.push(e.message));

await test('F01-H1', 'study preflop: fold to BTN, open, see BB defend', async () => {
  byRole('button', 'Fold jusqu\'au BTN').click();
  await sleep(100);
  byRole('button', 'Raise 2.5').click();
  await sleep(100);
  [...doc().querySelectorAll('.act-btn')].find((b) => b.textContent === 'Fold').click();
  await sleep(100);
  const info = await waitFor(() => doc().querySelector('[aria-label="Infos du spot"]'));
  assert(info.textContent.includes('BB doit jouer'), 'BB doit jouer');
});
await test('F01-E1', 'back: clicking an earlier chip rewinds the line', async () => {
  byRole('button', 'Revenir à cette décision').click();
  await sleep(150);
  assert(doc().querySelector('[aria-label="Infos du spot"]').textContent.includes('BTN doit jouer'), 'BTN doit jouer again');
});
await test('F02-H1', 'postflop: call, deal a random flop, get a flop strategy', async () => {
  byRole('button', 'Raise 2.5').click(); await sleep(100);
  [...doc().querySelectorAll('.act-btn')].find((b) => b.textContent === 'Fold').click(); await sleep(100);
  byRole('button', 'Call').click(); await sleep(100);
  byRole('button', 'Au hasard').click();
  const info = await waitFor(() => doc().querySelector('[aria-label="Infos du spot"]'));
  assert(info.textContent.includes('Flop'), 'on the flop');
  assert(doc().querySelector('[aria-label="Catégories de mains"]'), 'category filters present');
});
await test('F02-E1', 'refresh mid-flow keeps the spot', async () => {
  const before = doc().querySelector('[aria-label="Ligne d\'action"]').textContent;
  await load(frame.contentWindow.location.hash);
  await waitFor(() => doc().querySelector('[aria-label="Infos du spot"]'));
  assert(doc().querySelector('[aria-label="Ligne d\'action"]').textContent === before, 'same line after reload');
});
await test('F03-H1', 'filter: clicking a hand category dims the others; P clears', async () => {
  const row = doc().querySelector('.cat-row');
  row.click(); await sleep(100);
  assert(doc().querySelector('.cat-row[aria-pressed="true"]'), 'pressed');
  doc().body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
  await sleep(100);
  assert(!doc().querySelector('.cat-row[aria-pressed="true"]'), 'cleared');
});
await test('F03-H2', 'decision tree: verdict, reasons and hand groups replace Actions and ICM', async () => {
  const tree = doc().querySelector('.dtree');
  assert(tree, 'panel');
  assert(tree.querySelector('.dt-verdict strong')?.textContent.trim(), 'verdict');
  assert(tree.querySelectorAll('.dt-why li').length >= 1, 'reasons');
  assert(tree.querySelectorAll('.dt-groups li').length >= 2, 'hand groups');
  assert(tree.querySelector('.dt-path')?.textContent.includes('Flop'), 'street path');
  assert(!doc().querySelector('.icm-panel') && !doc().querySelector('.action-row'), 'old panels gone');
});
await test('F04-H1', 'ranges tab shows both players', async () => {
  doc().body.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
  await sleep(600);
  assert(doc().querySelectorAll('.range-panel').length === 2, 'two panels');
});
await test('F05-H1', 'trainer spot drill: start, act, get graded', async () => {
  await load('#/practice');
  byRole('button', 'Face à un open').click();
  byRole('button', 'Commencer la session').click();
  const btn = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button'));
  btn.click();
  const g = await waitFor(() => doc().querySelector('.feedback .grade'));
  assert(/Meilleur coup|Correct|Imprécision|Erreur|Grosse erreur/.test(g.textContent), 'graded');
});
await test('F05-H2', 'layout: no session or combos panel on the right, played hands under the actions', async () => {
  assert(!doc().querySelector('.combos-panel') && !doc().querySelector('.decision-log'), 'panels removed');
  assert(doc().querySelector('.action-bar + .played-hands .hand-row') && !doc().querySelector('.practice-side .hand-list'), 'played hands right under the action buttons');
});
await test('F05-E1', 'double click on an action records one decision', async () => {
  byRole('button', 'Main suivante').click();
  const btn = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
  btn.click(); btn.click();
  await sleep(200);
  const items = doc().querySelectorAll('.played-hands .hand-row').length;
  assert(items === 2, `expected 2 hands of one decision, got ${items}`);
});
await test('F05-E2', 'keyboard only: digit keys act, space deals next', async () => {
  doc().body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
  doc().body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
  await waitFor(() => doc().querySelectorAll('.played-hands .hand-row').length === 3);
});
await test('F06-H1', 'full hand mode plays to the end', async () => {
  byRole('button', 'Terminer la session').click();
  await load('#/practice');
  byRole('button', 'Mains complètes').click();
  byRole('button', 'Commencer la session').click();
  for (let n = 0; n < 12; n++) {
    const b = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button'), 6000);
    if (/Main suivante/.test(b.textContent)) return;
    b.click();
    await sleep(700);
  }
  throw new Error('hand did not finish in 12 actions');
});
await test('F07-H1', 'stats list saved sessions and expand', async () => {
  byRole('button', 'Terminer la session').click();
  await sleep(300);
  await load('#/stats');
  const head = await waitFor(() => doc().querySelector('.session-head'));
  head.click(); await sleep(100);
  assert(doc().querySelector('.session.open table'), 'expanded table');
});
await test('F08-H1', 'practice at 50bb: the stack choice reaches the table', async () => {
  await load('#/practice');
  const sel = await waitFor(() => doc().querySelector('select[aria-label="Stack effectif"]'));
  sel.value = '50'; sel.dispatchEvent(new Event('change', { bubbles: true }));
  byRole('button', 'Commencer la session').click();
  const btn = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
  assert([...doc().querySelectorAll('.table-top .pill')].some((p) => p.textContent === '50bb'), '50bb pill');
  btn.click();
  await waitFor(() => doc().querySelector('.feedback .grade'));
  byRole('button', 'Terminer la session').click();
  await sleep(300);
});
await test('F09-H1', 'leakfinder live action: one profile per opponent, with the shown hand', async () => {
  await load('#/data');
  const at = (p) => new URL(p, frame.contentWindow.location.href).href;
  const ds = await frame.contentWindow.eval(`import('${at('js/data/datastore.js')}')`);
  const vl = await frame.contentWindow.eval(`import('${at('js/data/villains.js')}')`);
  ds.clearAll();
  ds.importFiles([{ name: 'h.txt', text: PS_HANDS2 }]);
  await vl.villainsReady();
  await load('#/leaks');
  (await waitFor(() => [...doc().querySelectorAll('[aria-label="Vue Leakfinder"] button')].find((b) => b.textContent === 'Live action'))).click();
  const row = await waitFor(() => [...doc().querySelectorAll('tr.v-row')].find((r) => r.querySelector('.v-name').textContent === 'V5'));
  assert(doc().querySelectorAll('tr.v-row').length === 5, `5 opponents: ${doc().querySelectorAll('tr.v-row').length}`);
  assert(/^2$/.test(row.children[2].textContent), `hands with V5: ${row.children[2].textContent}`);
  row.click();
  const card = await waitFor(() => doc().querySelector('.v-card'));
  assert(/1 pot en tête-à-tête/.test(card.textContent) && /Brelan ou mieux/.test(card.textContent) && /mise/.test(card.querySelector('.v-sd').textContent), `card: ${card.textContent.slice(0, 300)}`);
  ds.clearAll();
});
await test('F10-H1', 'my data: an import is a session with a recap, a run meter and HUD stats', async () => {
  await load('#/data');
  const ds = await frame.contentWindow.eval(`import('${new URL('js/data/datastore.js', frame.contentWindow.location.href).href}')`);
  ds.clearAll();
  const r1 = ds.importFiles([{ name: 'h.txt', text: PS_HANDS2 }]);
  const r2 = ds.importFiles([{ name: 'h-copy.txt', text: PS_HANDS2 }]);
  const r3 = ds.importFiles([{ name: 'h-other.txt', text: PS_HANDS2 + '\n' }]);
  assert(r1.ok === 1 && r1.newHands === 2 && r1.newTournaments === 1, 'first import');
  assert(r2.ok === 0 && r2.duplicates.length === 1, 'same file again: skipped');
  assert(r3.ok === 1 && r3.newHands === 0 && r3.newTournaments === 0, 'same hands in another file: merged');
  assert(ds.getTournaments().length === 1 && ds.getHandRecords().length === 2 && ds.getImportSessions().length === 1, 'no duplicate tournament, hand or session');
  await load('#/data');
  const sess = await waitFor(() => doc().querySelector('.session-detail'));
  assert(doc().querySelectorAll('.session-chip').length === 1 && /2 entrées dont 1 re-entry/.test(sess.textContent) && /ABI 5,00/.test(sess.textContent), `recap: ${sess.textContent.slice(0, 300)}`);
  await waitFor(() => /décisions? notées? avec tes chartes actuelles/.test(sess.querySelector('.session-review').textContent));
  assert(doc().querySelector('.run-bar .run-marker') && doc().querySelector('svg.wchart polyline'), 'run meter and graph');
  await load('#/leaks');
  (await waitFor(() => [...doc().querySelectorAll('[aria-label="Vue Leakfinder"] button')].find((b) => b.textContent === 'Stats'))).click();
  await waitFor(() => doc().querySelectorAll('.hud-stat').length >= 7);
  const vpip = [...doc().querySelectorAll('.hud-stat')].find((s) => s.querySelector('.name').textContent === 'VPIP');
  assert(vpip.querySelector('.val').textContent === '50', `VPIP ${vpip.querySelector('.val').textContent}`);
  ds.clearAll();
});
await test('F10-G1', 'gateways: PokerStars has its own folder state next to Winamax; a synced file is read once', async () => {
  await load('#/data');
  const at = (p) => new URL(p, frame.contentWindow.location.href).href;
  const ds = await frame.contentWindow.eval(`import('${at('js/data/datastore.js')}')`);
  const gw = await frame.contentWindow.eval(`import('${at('js/data/gateway.js')}')`);
  ds.clearAll();
  const titles = await waitFor(() => { const t = [...doc().querySelectorAll('.panel.gateway .panel-title')].map((x) => x.textContent); return t.length === 2 && t; });
  assert(titles.join('|') === 'Passerelle Winamax|Passerelle PokerStars', `panels: ${titles}`);
  // A made-up folder: the summary, the hand history (as the copy script names them) and a file to ignore.
  const file = (text, lastModified) => ({ kind: 'file', getFile: async () => ({ size: text.length, lastModified, text: async () => text }) });
  const dir = { name: 'PokerStars', async* entries() { yield ['Hero_TS1.txt', file(PS_SUMMARY, 1)]; yield ['Hero_HH1.txt', file(PS_HANDS, 2)]; yield ['notes.pdf', file('x', 3)]; } };
  const r1 = await gw.syncFolder(dir, 'pokerstars');
  assert(r1.room === 'pokerstars' && r1.total === 2 && r1.read === 2 && r1.report.ok === 2 && r1.report.newTournaments === 1 && r1.report.newHands === 2, `first sync ${JSON.stringify({ ...r1, report: r1.report.ok })}`);
  const r2 = await gw.syncFolder(dir, 'pokerstars');
  assert(r2.read === 0 && !r2.report, 'second sync: nothing new');
  assert(Object.keys(ds.getGateway('pokerstars').seen).length === 2 && !Object.keys(ds.getGateway('winamax').seen).length, 'state kept per room');
  assert(ds.getImportSessions()[0].source === 'pokerstars' && ds.getTournaments()[0].files.length === 2, 'summary and hands joined in one PokerStars tournament');
  ds.clearAll();
  // Real PokerStars KO: the bounty is only in the hand header's buy-in, and the summary read afterwards must not undo it.
  ds.importFiles([{ name: 'ko-hh.txt', text: PS_HANDS.replace(/€4\.50\+€0\.50/g, '€1.50+€3.00+€0.50').replace(/[^\n]*bounty[^\n]*\n/gi, '') }, { name: 'ko-ts.txt', text: PS_SUMMARY }]);
  assert(ds.getTournaments()[0].type === 'ko', `KO kept after the summary: ${ds.getTournaments()[0].type}`);
  ds.clearAll();
  assert(ds.getGateway('pokerstars').folder === 'PokerStars' && !Object.keys(ds.getGateway('pokerstars').seen).length, 'clearing the data keeps the folder and reads it again');
  gw.forgetFolder('pokerstars');
});
// Play a drill until a hand is finished and listed, answering every decision.
async function playUntilHandListed(drillName) {
  await load('#/practice');
  byRole('button', drillName).click();
  byRole('button', 'Commencer la session').click();
  for (let n = 0; n < 40; n++) {
    if (doc().querySelector('.hand-row')) return;
    const b = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button'), 8000);
    b.click();
    await sleep(400);
  }
  throw new Error('no hand finished');
}
await test('F11-H1', 'postflop drill: decisions after the flop, XP gained, hand listed', async () => {
  await playUntilHandListed('Postflop');
  const log = doc().querySelector('.table-top').textContent;
  assert(/Flop|Turn|River/.test(log), `postflop decisions: ${log.slice(0, 80)}`);
  assert(/\+\d+ XP/.test(doc().querySelector('.progress-strip').textContent), 'XP shown');
});
await test('F11-H2', 'played hand opens a street-by-street replay', async () => {
  doc().querySelector('.hand-row').click();
  const rep = await waitFor(() => doc().querySelector('.replay'));
  assert(rep.querySelectorAll('.replay-street').length >= 2 && rep.querySelector('.ra-decision'), 'streets and graded decision');
  doc().querySelector('.modal-head button').click();
  byRole('button', 'Terminer la session').click();
  await sleep(300);
});
await test('F11-H3', 'postflop short: 15bb says push/fold, 20bb deals only played lines, every decision has a strategy', async () => {
  const start = async (stack) => {
    await load('#/practice');
    byRole('button', 'Postflop').click();
    await sleep(100);
    const sel = doc().querySelector('select[aria-label="Stack effectif"]');
    sel.value = String(stack); sel.dispatchEvent(new Event('change'));
    byRole('button', 'Commencer la session').click();
    await sleep(300);
  };
  await start(15);
  assert(/tapis ou fold/.test(doc().querySelector('.result')?.textContent || ''), 'push/fold message at 15bb');
  assert(doc().querySelector('.result').offsetWidth <= doc().querySelector('.felt').offsetWidth, 'the message stays on the table');
  const handsTile = () => [...doc().querySelectorAll('.stat')].find((x) => /Mains/.test(x.textContent)).querySelector('.stat-value').textContent;
  const before = handsTile();
  byRole('button', 'Main suivante').click();
  await sleep(100);
  assert(handsTile() !== before, 'Main suivante deals when the hand ended without a decision');
  byRole('button', 'Terminer la session').click();
  await start(20);
  let graded = 0;
  for (let n = 0; n < 60 && graded < 6; n++) {
    const fl = doc().querySelector('.freq-list');
    if (fl) { graded++; assert(!/–/.test(fl.textContent), `strategy missing: ${fl.textContent}`); }
    const b = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button'), 8000);
    b.click();
    await sleep(250);
  }
  assert(graded >= 3, `graded ${graded}`);
  assert(!/–/.test(doc().querySelector('.stats-row').textContent), 'score and EV are numbers');
  byRole('button', 'Terminer la session').click();
  await sleep(300);
});
await test('F12-H1', 'multiway drill: three or more players see the flop', async () => {
  await playUntilHandListed('Multiway');
  doc().querySelector('.hand-row').click();
  const rep = await waitFor(() => doc().querySelector('.replay'));
  const pre = rep.querySelector('.replay-street');
  const inPot = [...pre.querySelectorAll('li')].filter((li) => !/Fold/.test(li.querySelector('.ra-act').textContent)).map((li) => li.querySelector('.ra-pos').textContent);
  assert(new Set(inPot).size >= 3, `players in: ${[...new Set(inPot)].join(',')}`);
  doc().querySelector('.modal-head button').click();
  byRole('button', 'Terminer la session').click();
  await sleep(300);
});
await test('F12-H2', 'random spots drill: no setup choices, 10 hands mix every spot type', async () => {
  await load('#/practice');
  byRole('button', 'Spots aléatoires').click();
  await sleep(100);
  assert(!doc().querySelector('[aria-label="Position"]') && !doc().querySelector('[aria-label="Stack effectif"]'), 'no position or stack choice');
  byRole('button', 'Commencer la session').click();
  const seen = new Set();
  const hands = () => +[...doc().querySelectorAll('.stat')].find((x) => /Mains/.test(x.textContent))?.textContent.replace(/\D/g, '');
  for (let n = 0; n < 300 && hands() <= 10; n++) {
    const pills = [...doc().querySelectorAll('.table-top .pill')].map((p) => p.textContent);
    assert(pills[0] === '🎲 Aléatoire', `mix pill: ${pills[0]}`);
    seen.add(pills[1]);
    const street = { Flop: 3, Turn: 4, River: 5 }[pills[2]] || 0;
    assert(doc().querySelectorAll('.board .pcard').length === street, `street ${pills[2]} with ${doc().querySelectorAll('.board .pcard').length} board cards`);
    const b = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button'), 8000);
    b.click();
    await sleep(250);
  }
  assert(seen.size === 8, `spot types in 10 hands: ${[...seen].join(', ')}`);
  byRole('button', 'Terminer la session').click();
  await sleep(300);
});
await test('F13-H1', 'progression page shows the level, XP and badges', async () => {
  await load('#/stats');
  await waitFor(() => doc().querySelector('.hero-card'));
  assert(doc().querySelectorAll('.badge-card.on').length >= 1 && doc().querySelector('.player-chip .level-badge'), 'badge earned, player chip');
});
await test('F14-H1', 'BB charts drill: the BB plays its 50bb, then 25bb chart, explained', async () => {
  for (const depth of [50, 25]) {
    await load('#/practice');
    byRole('button', 'Défense BB (tes charts)').click();
    await waitFor(() => doc().querySelector('[aria-label="Profondeur"]'));
    byRole('button', depth + 'bb').click();
    byRole('button', 'Commencer la session').click();
    for (let n = 0; n < 3; n++) {
      const btn = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
      btn.click();
      const why = await waitFor(() => doc().querySelector('.feedback .why'));
      assert(why.textContent.includes(`Ton chart ${depth}bb (BB vs`), why.textContent);
      byRole('button', 'Main suivante').click();
    }
    byRole('button', 'Terminer la session').click();
  }
});
await test('F15-H1', 'study ⋯: make the BTN loose and add a 3.5bb open', async () => {
  await load('#/study');
  byRole('button', 'Fold jusqu\'au BTN').click();
  await sleep(100);
  byRole('button', 'Profil et sizings du BTN').click();
  const pop = await waitFor(() => doc().querySelector('.popover'));
  const slider = pop.querySelector('input[type="range"]');
  slider.value = '80';
  slider.dispatchEvent(new Event('change', { bubbles: true }));
  const input = await waitFor(() => doc().querySelector('.popover [aria-label="Nouveau sizing Open préflop (ou raise sur limp)"]'));
  input.value = '3.5';
  [...doc().querySelectorAll('.popover button')].find((b) => b.textContent === 'Ajouter').click();
  await waitFor(() => [...doc().querySelectorAll('.act-btn')].some((b) => b.textContent === 'Raise 3.5'));
  assert(/pp=/.test(frame.contentWindow.location.hash) && doc().querySelector('.chip-dots.on'), 'saved in the link, chip marked');
  doc().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await sleep(50);
  assert(!doc().querySelector('.popover'), 'Escape closes');
});
await test('F16-H1', 'practice: villain seat and covering are used', async () => {
  await load('#/practice');
  byRole('button', 'Face à un open').click();
  await sleep(50);
  doc().querySelector('[aria-label="Position du vilain"] button:nth-child(5)').click(); // BTN
  await sleep(50);
  doc().querySelector('[aria-label="Tapis"] input[value="hero"]').click();
  await sleep(50);
  doc().querySelector('[aria-label="Position"] button:nth-child(2)').click(); // HJ: before the BTN
  await sleep(50);
  assert(doc().querySelector('.setup .neg') && byRole('button', 'Commencer la session').disabled, 'HJ cannot face a BTN open');
  doc().querySelector('[aria-label="Position"] button:nth-child(1)').click(); // any
  await sleep(50);
  byRole('button', 'Commencer la session').click();
  for (let n = 0; n < 3; n++) {
    await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
    const seats = [...doc().querySelectorAll('.seat:not(.folded) .seat-plate strong')].map((s) => s.textContent);
    assert(seats.includes('BTN') && /Tu couvres/.test(doc().querySelector('.table-top').textContent), `villain BTN, covering (${seats})`);
    doc().querySelector('[aria-label="Tes actions"] button.act').click();
    await waitFor(() => doc().querySelector('.feedback'));
    byRole('button', 'Main suivante').click();
  }
  byRole('button', 'Terminer la session').click();
});
await test('F16-H2', 'practice: every drill shows the villain and Tapis fields; postflop deals the chosen villain', async () => {
  await load('#/practice');
  for (const d of ['Ouverture', 'BTN vs BB au flop', 'Mains complètes', 'Postflop']) {
    byRole('button', d).click();
    await sleep(30);
    const labels = [...doc().querySelectorAll('.setup-opts .field-label')].map((l) => l.textContent);
    assert(labels.includes('Position du vilain') && labels.includes('Tapis') && doc().querySelectorAll('[aria-label="Tapis"] input[type="radio"]').length === 3, `${d}: ${labels}`);
  }
  doc().querySelector('[aria-label="Position du vilain"] button:nth-child(7)').click(); // BB
  await sleep(30);
  byRole('button', 'Commencer la session').click();
  for (let n = 0; n < 3; n++) {
    await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act') || /impossible/.test(doc().querySelector('.result')?.textContent || ''));
    const seats = [...doc().querySelectorAll('.seat:not(.folded) .seat-plate strong')].map((s) => s.textContent);
    assert(seats.includes('BB') && !doc().querySelector('.seat.hero .seat-plate strong').textContent.includes('BB'), `BB is the villain (${seats})`);
    byRole('button', 'Terminer la session').click();
    await sleep(30);
    byRole('button', 'Commencer la session').click();
  }
  byRole('button', 'Terminer la session').click();
});
await test('F17-H1', 'programme: book a slot, launch it on a spot, the slot is marked done', async () => {
  await load('#/program');
  const free = await waitFor(() => doc().querySelector('.cal-cell.free'));
  free.click();
  const dlg = await waitFor(() => doc().querySelector('.modal'));
  [...dlg.querySelectorAll('.type-pick')].find((b) => /Entraînement/.test(b.textContent)).click();
  [...doc().querySelectorAll('.modal button')].find((b) => b.textContent === 'Planifier').click();
  await waitFor(() => doc().querySelector('.cal-slot'));
  // No imported data in the test profile: launch the slot on a hand-made spot.
  const store = await frame.contentWindow.eval(`import('${new URL('js/store.js', frame.contentWindow.location.href).href}')`);
  const pr = await frame.contentWindow.eval(`import('${new URL('js/ui/practice.js', frame.contentWindow.location.href).href}')`);
  const slot = store.getSlots()[0];
  pr.startProgram({ slotId: slot.id, spots: [{ title: 'BB vs open BTN · 50–80bb', d: { sc: 'VO', hp: 5, vp: 3, s: 50, o: '2.5' } }], random: false });
  frame.contentWindow.location.hash = '#/practice';
  const btn = await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
  assert(/BB vs open BTN/.test(doc().querySelector('.table-top').textContent), 'programme spot shown');
  btn.click();
  await waitFor(() => doc().querySelector('.feedback .why'));
  assert(/Ton chart 50bb \(BB vs open BTN\)/.test(doc().querySelector('.feedback .why').textContent), 'graded against the 50bb chart');
  byRole('button', 'Terminer la session').click();
  await sleep(200);
  assert(store.getSlots()[0].done?.decisions === 1, 'slot done');
  assert(store.getSlots()[0].done?.minutes >= 5, 'training time counted');
  store.saveSlots([]);
});
await test('F17-H2', 'programme: a past grind slot is validated in one click and counts in the week\'s hours', async () => {
  const mod = (path) => frame.contentWindow.eval(`import('${new URL(path, frame.contentWindow.location.href).href}')`);
  let store = await mod('js/store.js');
  const d = new Date(Date.now() - 4 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  // Earlier today (or late yesterday): still this week unless today is Monday before 4am.
  store.saveSlots([{ id: 'g1', start: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`, minutes: 90, type: 'grind', title: 'Session test', done: null }]);
  store.saveGoals({ total: 20 });
  await load('#/program');
  store = await mod('js/store.js'); // the reloaded page's own store
  const fait = await waitFor(() => byRole('button', 'Valider Session test'));
  const thisWeek = new Date(store.getSlots()[0].start) >= (await mod('js/data/program.js')).weekStart();
  fait.click();
  await sleep(100);
  assert(store.getSlots()[0].done?.minutes === 90, 'validated with the planned length');
  if (thisWeek) assert(doc().querySelector('.big-hours').textContent === '1h30', doc().querySelector('.big-hours').textContent);
  assert(/objectif 20h/.test(doc().querySelector('.week-sum').textContent), 'weekly goal shown');
  store.saveSlots([]); store.saveGoals({});
});
await test('F17-H3', 'programme: the imported agenda shows as busy time; a slot has its Google / Outlook links', async () => {
  const mod = (path) => frame.contentWindow.eval(`import('${new URL(path, frame.contentWindow.location.href).href}')`);
  let store = await mod('js/store.js');
  const day = new Date(); day.setDate(day.getDate() + 1); day.setHours(0, 0, 0, 0); // tomorrow
  const p = (n) => String(n).padStart(2, '0');
  const key = `${day.getFullYear()}-${p(day.getMonth() + 1)}-${p(day.getDate())}`;
  store.saveAgenda({ name: 'test.ics', at: new Date().toISOString(), events: [{ title: 'Rendez-vous test', start: new Date(`${key}T14:00`).getTime(), end: new Date(`${key}T15:00`).getTime(), allDay: false }] });
  store.saveSlots([{ id: 's1', start: `${key}T14:30`, minutes: 120, type: 'grind', title: 'Grind test', note: '', done: null }]);
  await load('#/program');
  store = await mod('js/store.js');
  const nav = await waitFor(() => doc().querySelector('.cal-grid'));
  if (day.getDay() === 1) byRole('button', 'Semaine suivante').click(); // tomorrow is next week
  await waitFor(() => [...doc().querySelectorAll('.cal-busy')].some((b) => /Rendez-vous test/.test(b.textContent)));
  [...doc().querySelectorAll('.cal-slot')].find((b) => /Grind test/.test(b.textContent)).click();
  const dlg = await waitFor(() => doc().querySelector('.modal'));
  assert(/En même temps dans ton agenda : Rendez-vous test/.test(dlg.textContent), 'clash shown');
  const g = [...dlg.querySelectorAll('a')].find((a) => a.textContent === 'Google');
  assert(g && g.href.startsWith('https://calendar.google.com/') && /Grind\+test/.test(g.href), 'Google link');
  dlg.querySelector('.icon-btn').click();
  void nav;
  store.saveSlots([]); store.saveAgenda(null);
});
await test('F18-H1', 'leakfinder: « Étudier » on a red spot opens it in Practice, ready to start', async () => {
  // Three hands where the hero folds AA first in on the BTN: a clear weak spot.
  const foldAA = (n) => `PokerStars Hand #${4000 + n}: Tournament #444, €4.50+€0.50 EUR Hold'em No Limit - Level II (50/100) - 2026/10/21 21:0${n}:00 CET [2026/10/21 15:0${n}:00 ET]
Table '444 1' 6-max Seat #3 is the button
Seat 1: V1 (5000 in chips)
Seat 2: V2 (5000 in chips)
Seat 3: Hero (3000 in chips)
Seat 4: V4 (5000 in chips)
Seat 5: V5 (5000 in chips)
Seat 6: V6 (5000 in chips)
V4: posts small blind 50
V5: posts big blind 100
*** HOLE CARDS ***
Dealt to Hero [Ah Ad]
V6: folds
V1: folds
V2: folds
Hero: folds
V4: folds
Uncalled bet (50) returned to V5
V5 collected 100 from pot
*** SUMMARY ***
Total pot 100 | Rake 0
`;
  await load('#/data');
  const ds = await frame.contentWindow.eval(`import('${new URL('js/data/datastore.js', frame.contentWindow.location.href).href}')`);
  ds.clearAll();
  ds.importFiles([{ name: 'h444.txt', text: [1, 2, 3].map(foldAA).join('\n\n') }]);
  await load('#/leaks');
  (await waitFor(() => [...doc().querySelectorAll('[aria-label="Vue Leakfinder"] button')].find((b) => b.textContent === 'Mes spots'))).click();
  const btn = await waitFor(() => doc().querySelector('tr.spot-row.v-weak button'));
  assert(btn.textContent === 'Étudier' && !doc().querySelector('tr.spot-row:not(.v-weak) button'), 'only red spots get the button');
  btn.click();
  const panel = await waitFor(() => doc().querySelector('.target-spot'));
  assert(/BTN first in/.test(panel.textContent) && frame.contentWindow.location.hash === '#/practice', 'spot preloaded in Practice');
  byRole('button', 'Commencer la session').click();
  await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
  assert(doc().querySelector('.seat.hero .seat-plate strong').textContent === 'BTN' && /30bb/.test(doc().querySelector('.table-top').textContent), 'BTN first in at 30bb');
  byRole('button', 'Terminer la session').click();
  ds.clearAll();
});
await test('F05-H3', 'over 300 stored hands, an old session without a hand list does not break the next decision', async () => {
  await load('#/practice');
  const store = await frame.contentWindow.eval(`import('${new URL('js/store.js', frame.contentWindow.location.href).href}')`);
  const base = { startedAt: new Date().toISOString(), drill: 'rfi', hands: 1, decisionsCount: 1, mistakes: 0, scoreSum: 1, evLoss: 0, decisions: [] };
  store.saveSession({ ...base, id: 'old-no-log' });
  store.saveSession({ ...base, id: 'many-logs', handsLog: Array.from({ length: 310 }, () => ({ decisions: [] })) });
  byRole('button', 'Ouverture').click();
  byRole('button', 'Commencer la session').click();
  (await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'))).click();
  await waitFor(() => doc().querySelector('.feedback .grade'));
  assert(store.getSessions().find((s) => s.id === 'many-logs').handsLog.length <= 300, 'hands are still capped');
  byRole('button', 'Terminer la session').click();
  await sleep(300);
  store.clearSessions();
});
await test('F19-H1', 'backup: export then import restores the data, a wrong file changes nothing', async () => {
  await load('#/data');
  assert(doc().querySelector('.backup') && byRole('button', 'Exporter mes données'), 'panel shown');
  const bk = await frame.contentWindow.eval(`import('${new URL('js/data/backup.js', frame.contentWindow.location.href).href}')`);
  const ls = frame.contentWindow.localStorage;
  ls.setItem('gtoc.test', '{"sessions":[],"mark":1}');
  const ds = await frame.contentWindow.eval(`import('${new URL('js/data/datastore.js', frame.contentWindow.location.href).href}')`);
  await ds.replaceData('{"mark":2}');
  const file = bk.exportBackup();
  ls.setItem('gtoc.test', '{"sessions":[]}');
  await ds.replaceData(null);
  await bk.importBackup(file);
  assert(JSON.parse(ls.getItem('gtoc.test')).mark === 1 && JSON.parse(ds.dataJSON()).mark === 2, 'restored');
  let refused = 0;
  for (const bad of ['pas du json', '{"app":"autre"}', '{"app":"spotwise-backup","training":"{abîmé"}']) { try { await bk.importBackup(bad); } catch { refused++; } }
  assert(refused === 3 && JSON.parse(ls.getItem('gtoc.test')).mark === 1, 'wrong files refused');
  ls.removeItem('gtoc.test'); await ds.replaceData(null);
});
await test('F19-H2', 'hand data left in localStorage moves to IndexedDB at load and frees the room', async () => {
  localStorage.setItem('gtoc.data.test', '{"v":4,"screenNames":["Migre"]}');
  await load('#/data');
  const ds = await frame.contentWindow.eval(`import('${new URL('js/data/datastore.js', frame.contentWindow.location.href).href}')`);
  assert(localStorage.getItem('gtoc.data.test') === null && ds.getScreenNames()[0] === 'Migre', 'moved');
  await load('#/data');
  const again = await frame.contentWindow.eval(`import('${new URL('js/data/datastore.js', frame.contentWindow.location.href).href}')`);
  assert(again.getScreenNames()[0] === 'Migre', 'read back from IndexedDB');
  await again.replaceData(null);
});
await test('F20-H1', 'tournament: setup, table with field and blinds, then a note and a recap at the end', async () => {
  await load('#/practice');
  byRole('button', 'Tournoi').click();
  await sleep(50);
  const num = (label, v) => { const i = doc().querySelector(`input[aria-label="${label}"]`); i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); };
  num('Nombre de joueurs', 18);
  await sleep(50);
  num('Mains à jouer', 12);
  await sleep(50);
  assert(!doc().querySelector('[aria-label="Position"]') && /3 places payées/.test(doc().querySelector('.setup-opts').textContent), 'prize pool shown, no spot to choose');
  byRole('button', 'Commencer le tournoi').click();
  assert(/18/.test(doc().querySelector('.tour-hud').textContent), 'field shown');
  for (let n = 0; n < 200 && !doc().querySelector('.recap'); n++) {
    assert(!/NaN|undefined/.test(doc().querySelector('.table-area')?.textContent || ''), 'clean table');
    const b = doc().querySelector('[aria-label="Tes actions"] button');
    if (b) b.click();
    await sleep(60);
  }
  const recap = await waitFor(() => doc().querySelector('.recap'), 8000);
  assert(/Note/.test(recap.textContent) && /\/ 18/.test(recap.textContent) && /Ce que tu as bien fait/.test(recap.textContent), 'recap');
  byRole('button', 'Nouveau tournoi').click();
  await sleep(50);
  assert(doc().querySelector('.setup-opts'), 'back to the setup');
});
await test('F21-H1', 'leakfinder stats: the last sessions with their numbers and spots, « Étudier » trains them', async () => {
  const foldAA = (n) => `PokerStars Hand #${5000 + n}: Tournament #555, €4.50+€0.50 EUR Hold'em No Limit - Level II (50/100) - 2026/10/22 21:0${n}:00 CET [2026/10/22 15:0${n}:00 ET]
Table '555 1' 6-max Seat #3 is the button
Seat 1: V1 (5000 in chips)
Seat 2: V2 (5000 in chips)
Seat 3: Hero (3000 in chips)
Seat 4: V4 (5000 in chips)
Seat 5: V5 (5000 in chips)
Seat 6: V6 (5000 in chips)
V4: posts small blind 50
V5: posts big blind 100
*** HOLE CARDS ***
Dealt to Hero [Ah Ad]
V6: folds
V1: folds
V2: folds
Hero: folds
V4: folds
Uncalled bet (50) returned to V5
V5 collected 100 from pot
*** SUMMARY ***
Total pot 100 | Rake 0
`;
  await load('#/data');
  const ds = await frame.contentWindow.eval(`import('${new URL('js/data/datastore.js', frame.contentWindow.location.href).href}')`);
  ds.clearAll();
  ds.importFiles([{ name: 'h555.txt', text: [1, 2, 3].map(foldAA).join('\n\n') }]);
  await load('#/leaks');
  (await waitFor(() => [...doc().querySelectorAll('[aria-label="Vue Leakfinder"] button')].find((b) => b.textContent === 'Stats'))).click();
  const card = await waitFor(() => doc().querySelector('.last-sessions .session-card'));
  assert(/3 mains/.test(card.textContent) && /BTN first in/.test(card.textContent) && /3 erreurs/.test(card.textContent), card.textContent.slice(0, 200));
  card.querySelector('button').click();
  await waitFor(() => doc().querySelector('[aria-label="Tes actions"] button.act'));
  assert(frame.contentWindow.location.hash === '#/practice' && doc().querySelector('.seat.hero .seat-plate strong').textContent === 'BTN', 'training on the spot');
  byRole('button', 'Terminer la session').click();
  ds.clearAll();
});
await test('U-TABLE', '8-max and full ring: seats, speaking order, early ranges tighter than the LJ', () => {
  for (const n of [8, 9]) {
    const cfg = { ...DEFAULT_CFG, seats: n };
    let st = initialState(cfg);
    const order = [];
    while (!st.terminal) { order.push(POS[st.toAct]); st = applyAction(st, { type: 'fold' }); }
    assert(order.join(' ') === (n === 9 ? 'UTG UTG+1 MP LJ HJ CO BTN SB' : 'UTG+1 MP LJ HJ CO BTN SB'), order.join(' '));
    const width = (p) => CLASSES.reduce((a, c) => a + openFreqs(p, c, 100).raise * c.combos.length, 0);
    assert(width(n - 1) < width(6) && width(6) < width(0), 'earlier seats open tighter');
  }
  let st = initialState({ ...DEFAULT_CFG, seats: 9 });
  st = applyAction(st, legalActions(st).find((a) => a.type === 'raise'));
  st = foldTo(st, 5);
  st = applyAction(st, legalActions(st).find((a) => a.type === 'call'));
  st = dealBoard(st, [0, 13, 26]);
  assert(POS[st.toAct] === 'BB' && isIP(st, 8), 'BB acts first after the flop against UTG');
});
await test('X01', 'no uncaught errors during flows', () => assert(!errors.length, errors.join('; ')));
await test('X02', 'every grid cell has an accessible name', async () => {
  await load('#/study');
  const cells = await waitFor(() => doc().querySelectorAll('[role="grid"] .cell').length === 169 && doc().querySelectorAll('[role="grid"] .cell'));
  assert([...cells].every((c) => c.getAttribute('aria-label')), 'labels');
});

const pass = results.filter((r) => r.ok).length;
document.getElementById('summary').textContent = `${pass}/${results.length} passed`;
document.getElementById('summary').className = pass === results.length ? 'pass' : 'fail';
document.getElementById('out').append(...results.map((r) => {
  const li = document.createElement('li');
  li.className = r.ok ? 'pass' : 'fail';
  li.textContent = `${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}${r.ok ? '' : ' — ' + r.err}`;
  return li;
}));
window.__results = results;
