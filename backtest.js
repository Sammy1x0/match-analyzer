// Walk-forward backtest: replay this season in date order, predict each game using only
// what was known beforehand, then compare with what happened and with the bookmaker's lines.
// Scores the model twice: "teams only" (season results) and "full" (plus who actually played,
// rest days, goalies/quarterbacks), and checks every market family's picks.
// Covers every league and cup in competitions.js. Cup teams are rated from their league games.
// Run: node backtest.js            (everything; writes backtest-results.json)
//      node backtest.js eng.1 nba  (chosen competitions, with the per-market detail; updates only those in the file)
const fs = require('fs');
const path = require('path');
const model = require('./model');
const lib = require('./lib');

const { LEAGUES, CUPS } = require('./competitions');
const EDGE = 0.05; // bet when model probability x odds - 1 is at least this
const LN = p => -Math.log(Math.max(p, 1e-9));
const newBook = () => ({ bets: 0, wins: 0, profit: 0 });
const bet = (book, odds, won) => { if (won === null) return; book.bets++; if (won) { book.wins++; book.profit += odds - 1; } else book.profit -= 1; };
const BETS = { result: ['h', 'd', 'a'], total: ['ov', 'un'], spread: ['sp_h', 'sp_a'] };

async function backtest(comp) {
  const { key, sport, name } = comp, cfg = model.SPORTS[sport];
  const snaps = await lib.snapshots(comp, cfg, 'cur', m => process.stderr.write(m + '\n'));
  const threeWay = !!cfg.draw;
  const keys = threeWay ? ['h', 'd', 'a'] : ['h', 'a'];
  const R = { key, name, sport, cup: !!comp.from, n: 0, withPlayers: 0, mk: { n: 0, modelHit: 0, baseHit: 0, mktHit: 0, modelLL: 0, baseLL: 0, mktLL: 0 },
    books: { result: newBook(), total: newBook(), spread: newBook() }, booksBase: { result: newBook(), total: newBook(), spread: newBook() }, families: {} };

  for (const s of snaps) {
    const { g, odds: o } = s;
    const actual = g.hs > g.as ? 'h' : g.hs < g.as ? 'a' : 'd';
    if (!threeWay && actual === 'd') continue;
    const half = x => x != null && Number.isInteger(x * 2);
    const lines = {}; if (o && half(o.total)) lines.total = o.total; if (o && half(o.spread) && cfg.type === 'normal') lines.spread = o.spread;
    const base = model.run(sport, s.home, s.away, s.avg, { lines, neutral: s.neutral });
    const full = model.run(sport, s.home, s.away, s.avg, { lines, neutral: s.neutral, avail: s.avail || undefined, counts: s.counts, props: s.props });
    const prob = m => Object.fromEntries(m.markets.map(k => [k.key, k.prob]));
    const pb = prob(base), pf = prob(full);
    const pickOf = p => keys.reduce((b, k) => (p[k] > p[b] ? k : b));
    R.n++; if (s.avail) R.withPlayers++;

    // Every market family: did the model's most likely outcome happen?
    const byGroup = {};
    for (const k of full.markets) if (full.groups[k.group].pick) (byGroup[k.group] ||= []).push(k);
    for (const [grp, rows] of Object.entries(byGroup)) {
      const pick = rows.reduce((b, r) => (r.prob > b.prob ? r : b));
      const won = lib.settle(pick.key, full, s, cfg);
      if (won === null) continue;
      const f = (R.families[grp.replace(/^(Home|Away) /, 'Team ')] ||= { n: 0, p: 0, hit: 0 });
      f.n++; f.p += pick.prob; f.hit += won ? 1 : 0;
    }
    for (const p of full.props || []) {
      const v = lib.propActual(sport, s.box?.[p.side], p); if (v == null || v === p.line) continue;
      const over = p.pOver >= 0.5, f = (R.families[`Player: ${p.stat}`] ||= { n: 0, p: 0, hit: 0 });
      f.n++; f.p += Math.max(p.pOver, p.pUnder); f.hit += (v > p.line) === over ? 1 : 0;
    }

    if (!o) continue;
    // Model vs bookmaker on the result
    if (keys.every(k => o[k])) {
      const inv = keys.map(k => 1 / o[k]), sum = inv.reduce((a, b) => a + b, 0);
      const mp = Object.fromEntries(keys.map((k, j) => [k, inv[j] / sum]));
      R.mk.n++; R.mk.modelHit += pickOf(pf) === actual; R.mk.baseHit += pickOf(pb) === actual; R.mk.mktHit += pickOf(mp) === actual;
      R.mk.modelLL += LN(pf[actual]); R.mk.baseLL += LN(pb[actual]); R.mk.mktLL += LN(mp[actual]);
    }
    // Flat one-unit bets wherever the model's probability beats the price by the edge threshold
    for (const [m, p, books] of [[full, pf, R.books], [base, pb, R.booksBase]]) for (const [bk, ks] of Object.entries(BETS)) {
      if (bk === 'total' && lines.total == null) continue;
      if (bk === 'spread' && lines.spread == null) continue;
      if (bk === 'result' && !keys.every(k => o[k])) continue;
      for (const k of ks) if (o[k] && p[k] != null && p[k] * o[k] - 1 >= EDGE) bet(books[bk], o[k], lib.settle(k, m, s, cfg));
    }
  }
  return R;
}

function report(R, detail) {
  const p = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : 'n/a');
  const roi = books => { const b = Object.values(books).reduce((s, x) => ({ bets: s.bets + x.bets, profit: s.profit + x.profit }), { bets: 0, profit: 0 }); return `${b.bets} bets, ${b.profit >= 0 ? '+' : ''}${b.profit.toFixed(1)} units, ROI ${p(b.profit, b.bets)}`; };
  const k = R.mk;
  console.log(`\n=== ${R.name}: ${R.n} games tested (${R.withPlayers} with player records) ===`);
  if (k.n) {
    console.log(`Right result:        teams only ${p(k.baseHit, k.n)}   full model ${p(k.modelHit, k.n)}   bookmaker ${p(k.mktHit, k.n)}   (${k.n} games with lines)`);
    console.log(`Probability quality: teams only ${(k.baseLL / k.n).toFixed(4)}  full model ${(k.modelLL / k.n).toFixed(4)}  bookmaker ${(k.mktLL / k.n).toFixed(4)}   (log loss, lower is better)`);
  }
  console.log(`Betting every edge >= ${EDGE * 100}%:  teams only ${roi(R.booksBase)}  |  full model ${roi(R.books)}`);
  if (!detail) return;
  console.log('Model picks by market (stated confidence -> how often right):');
  for (const [f, v] of Object.entries(R.families).sort((a, b) => b[1].n - a[1].n)) console.log(`  ${f.padEnd(34)} said ${p(v.p, v.n).padStart(6)} -> right ${p(v.hit, v.n).padStart(6)}  (${v.n})`);
}

(async () => {
  const want = process.argv.slice(2);
  const list = [...LEAGUES, ...CUPS].filter(l => !want.length || want.includes(l.key));
  const results = [];
  for (const lg of list) {
    try { const R = await backtest(lg); report(R, want.length > 0); results.push(R); }
    catch (e) { console.log(`\n=== ${lg.name}: failed (${e.stack || e.message}) ===`); }
  }
  const pc = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : 'n/a');
  const sumBooks = (Rs, which) => Rs.reduce((s, R) => { for (const b of Object.values(R[which])) { s.bets += b.bets; s.profit += b.profit; } return s; }, { bets: 0, profit: 0 });
  // One table per group, then every market family pooled across that group's competitions.
  const groups = [['Soccer leagues', R => R.sport === 'soccer' && !R.cup], ['Soccer cups', R => R.cup], ['NBA', R => R.key === 'nba'], ['NFL', R => R.key === 'nfl'], ['NHL', R => R.key === 'nhl'], ['MLB', R => R.key === 'mlb']];
  for (const [title, f] of groups) {
    const Rs = results.filter(f); if (!Rs.length) continue;
    console.log(`\n##### ${title} #####`);
    console.log('competition'.padEnd(28) + 'games  teams-only  full   bookmaker   edge bets   ROI');
    for (const R of Rs) { const b = sumBooks([R], 'books'); console.log(R.name.padEnd(28) + String(R.mk.n).padStart(5) + pc(R.mk.baseHit, R.mk.n).padStart(11) + pc(R.mk.modelHit, R.mk.n).padStart(8) + pc(R.mk.mktHit, R.mk.n).padStart(9) + String(b.bets).padStart(11) + pc(b.profit, b.bets).padStart(9)); }
    const T = Rs.reduce((t, R) => { for (const k of Object.keys(t)) t[k] += R.mk[k]; return t; }, { n: 0, modelHit: 0, baseHit: 0, mktHit: 0, modelLL: 0, baseLL: 0, mktLL: 0 });
    const a = sumBooks(Rs, 'booksBase'), b = sumBooks(Rs, 'books');
    console.log('ALL'.padEnd(28) + String(T.n).padStart(5) + pc(T.baseHit, T.n).padStart(11) + pc(T.modelHit, T.n).padStart(8) + pc(T.mktHit, T.n).padStart(9) + String(b.bets).padStart(11) + pc(b.profit, b.bets).padStart(9));
    if (T.n) console.log(`log loss: teams only ${(T.baseLL / T.n).toFixed(4)}, full ${(T.modelLL / T.n).toFixed(4)}, bookmaker ${(T.mktLL / T.n).toFixed(4)} | teams-only edge bets: ${a.bets}, ROI ${pc(a.profit, a.bets)}`);
    const fam = {};
    for (const R of Rs) for (const [k, v] of Object.entries(R.families)) { const x = (fam[k] ||= { n: 0, p: 0, hit: 0 }); x.n += v.n; x.p += v.p; x.hit += v.hit; }
    for (const [k, v] of Object.entries(fam).sort((x, y) => y[1].n - x[1].n)) console.log(`  ${k.padEnd(40)} said ${pc(v.p, v.n).padStart(6)} -> right ${pc(v.hit, v.n).padStart(6)}  (${v.n})`);
  }
  const a = sumBooks(results, 'booksBase'), b = sumBooks(results, 'books');
  console.log(`\n=== Everything, edge >= ${EDGE * 100}% ===`);
  console.log(`  teams only: ${a.bets} bets, ${a.profit.toFixed(1)} units, ROI ${pc(a.profit, a.bets)}`);
  console.log(`  full model: ${b.bets} bets, ${b.profit.toFixed(1)} units, ROI ${pc(b.profit, b.bets)}`);
  // A partial run replaces only the competitions it covered.
  const file = path.join(__dirname, 'backtest-results.json');
  let keep = []; if (want.length) { try { keep = JSON.parse(fs.readFileSync(file, 'utf8')).filter(R => !results.some(x => x.key === R.key)); } catch {} }
  fs.writeFileSync(file, JSON.stringify([...keep, ...results], null, 2));
})();
