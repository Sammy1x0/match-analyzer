// Walk-forward backtest: replay this season in date order, predict each game using only
// what was known beforehand, then compare with what happened and with the bookmaker's lines.
// Scores the model twice: "teams only" (season results) and "full" (plus who actually played,
// rest days, goalies/quarterbacks), and checks every market family's picks.
// Run: node backtest.js            (all leagues below)
//      node backtest.js eng.1 nba  (chosen leagues)
const fs = require('fs');
const path = require('path');
const model = require('./model');
const lib = require('./lib');

const LEAGUES = [
  ['eng.1', 'soccer', 'Premier League'], ['esp.1', 'soccer', 'La Liga'], ['ita.1', 'soccer', 'Serie A'],
  ['ger.1', 'soccer', 'Bundesliga'], ['fra.1', 'soccer', 'Ligue 1'],
  ['nba', 'basketball', 'NBA'], ['nfl', 'football', 'NFL'], ['nhl', 'hockey', 'NHL'],
];
const EDGE = 0.05; // bet when model probability x odds - 1 is at least this
const STAT = { Points: 'pts', Rebounds: 'reb', Assists: 'ast', '3-pointers made': 'tpm' };
const LN = p => -Math.log(Math.max(p, 1e-9));
const newBook = () => ({ bets: 0, wins: 0, profit: 0 });
const bet = (book, odds, won) => { if (won === null) return; book.bets++; if (won) { book.wins++; book.profit += odds - 1; } else book.profit -= 1; };
const BETS = { result: ['h', 'd', 'a'], total: ['ov', 'un'], spread: ['sp_h', 'sp_a'] };

async function backtest([key, sport, name]) {
  const cfg = model.SPORTS[sport];
  const snaps = await lib.snapshots(key, sport, cfg, 'cur', m => process.stderr.write(m + '\n'));
  const threeWay = !!cfg.draw;
  const keys = threeWay ? ['h', 'd', 'a'] : ['h', 'a'];
  const R = { key, name, n: 0, withPlayers: 0, mk: { n: 0, modelHit: 0, baseHit: 0, mktHit: 0, modelLL: 0, baseLL: 0, mktLL: 0 },
    books: { result: newBook(), total: newBook(), spread: newBook() }, booksBase: { result: newBook(), total: newBook(), spread: newBook() }, families: {} };

  for (const s of snaps) {
    const { g, odds: o } = s;
    const actual = g.hs > g.as ? 'h' : g.hs < g.as ? 'a' : 'd';
    if (!threeWay && actual === 'd') continue;
    const half = x => x != null && Number.isInteger(x * 2);
    const lines = {}; if (o && half(o.total)) lines.total = o.total; if (o && half(o.spread) && cfg.type === 'normal') lines.spread = o.spread;
    const base = model.run(sport, s.home, s.away, s.avg, { lines });
    const full = model.run(sport, s.home, s.away, s.avg, { lines, avail: s.avail || undefined, counts: s.counts, props: s.props });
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
      const pl = s.box?.[p.side].players.find(x => x.id === p.playerId); if (!pl) continue;
      const v = pl[STAT[p.stat]]; if (v === p.line) continue;
      const over = p.pOver >= 0.5, f = (R.families[`Player ${p.stat.toLowerCase()}`] ||= { n: 0, p: 0, hit: 0 });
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

function report(R) {
  const p = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : 'n/a');
  const roi = books => { const b = Object.values(books).reduce((s, x) => ({ bets: s.bets + x.bets, profit: s.profit + x.profit }), { bets: 0, profit: 0 }); return `${b.bets} bets, ${b.profit >= 0 ? '+' : ''}${b.profit.toFixed(1)} units, ROI ${p(b.profit, b.bets)}`; };
  const k = R.mk;
  console.log(`\n=== ${R.name}: ${R.n} games tested (${R.withPlayers} with player records) ===`);
  if (k.n) {
    console.log(`Right result:        teams only ${p(k.baseHit, k.n)}   full model ${p(k.modelHit, k.n)}   bookmaker ${p(k.mktHit, k.n)}   (${k.n} games with lines)`);
    console.log(`Probability quality: teams only ${(k.baseLL / k.n).toFixed(4)}  full model ${(k.modelLL / k.n).toFixed(4)}  bookmaker ${(k.mktLL / k.n).toFixed(4)}   (log loss, lower is better)`);
  }
  console.log(`Betting every edge >= ${EDGE * 100}%:  teams only ${roi(R.booksBase)}  |  full model ${roi(R.books)}`);
  console.log('Model picks by market (stated confidence -> how often right):');
  for (const [f, v] of Object.entries(R.families).sort((a, b) => b[1].n - a[1].n)) console.log(`  ${f.padEnd(34)} said ${p(v.p, v.n).padStart(6)} -> right ${p(v.hit, v.n).padStart(6)}  (${v.n})`);
}

(async () => {
  const want = process.argv.slice(2);
  const list = LEAGUES.filter(l => !want.length || want.includes(l[0]));
  const results = [];
  for (const lg of list) {
    try { const R = await backtest(lg); report(R); results.push(R); }
    catch (e) { console.log(`\n=== ${lg[2]}: failed (${e.stack || e.message}) ===`); }
  }
  const tot = which => results.reduce((s, R) => { for (const b of Object.values(R[which])) { s.bets += b.bets; s.profit += b.profit; } return s; }, { bets: 0, profit: 0 });
  const a = tot('booksBase'), b = tot('books');
  console.log(`\n=== All leagues, edge >= ${EDGE * 100}% ===`);
  console.log(`  teams only: ${a.bets} bets, ${a.profit.toFixed(1)} units, ROI ${(100 * a.profit / a.bets).toFixed(1)}%`);
  console.log(`  full model: ${b.bets} bets, ${b.profit.toFixed(1)} units, ROI ${(100 * b.profit / b.bets).toFixed(1)}%`);
  if (!want.length) fs.writeFileSync(path.join(__dirname, 'backtest-results.json'), JSON.stringify(results, null, 2));
})();
