// Measures the settings for player availability, rest, corners, bookings, halves/quarters
// and player props on LAST season's games, and writes them to params.json (which model.js
// loads). This season is left untouched so backtest.js stays a fair test.
// Run: node tune-extras.js
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');

const LEAGUES = { soccer: ['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1'], basketball: ['nba'], football: ['nfl'], hockey: ['nhl'] };
const cart = obj => Object.entries(obj).reduce((acc, [k, vs]) => acc.flatMap(a => vs.map(v => ({ ...a, [k]: v }))), [{}]);
const LN = p => -Math.log(Math.max(p, 1e-9));

// Average log loss of the result market over snapshots that have availability data.
function resultLL(sport, snaps, cfg) {
  let n = 0, ll = 0;
  for (const s of snaps) {
    if (!s.avail) continue;
    const act = s.g.hs > s.g.as ? 'h' : s.g.hs < s.g.as ? 'a' : 'd';
    if (act === 'd' && !cfg.draw) continue;
    const m = model.run(sport, s.home, s.away, s.avg, { cfg, avail: s.avail });
    ll += LN(m.markets.find(k => k.key === act).prob); n++;
  }
  return { n, ll: ll / n };
}
// Average log loss over a set of market keys, settled against what happened.
function marketsLL(sport, snaps, cfg, keys, extra = () => ({})) {
  let n = 0, ll = 0;
  for (const s of snaps) {
    const m = model.run(sport, s.home, s.away, s.avg, { cfg, avail: s.avail || undefined, ...extra(s) });
    for (const k of m.markets) {
      if (!keys.includes(k.key)) continue;
      const won = lib.settle(k.key, m, s, cfg);
      if (won === true) { ll += LN(k.prob); n++; }
    }
  }
  return { n, ll: n ? ll / n : Infinity };
}

(async () => {
  const params = {};
  for (const [sport, keys] of Object.entries(LEAGUES)) {
    const base = model.SPORTS[sport];
    const train = [];
    for (const k of keys) train.push(...await lib.snapshots(k, sport, base, 'prev', m => process.stderr.write(m + '\n')));
    const P = (params[sport] = {});
    console.log(`\n=== ${sport}: ${train.length} games from last season, ${train.filter(s => s.avail).length} with player records ===`);

    // 1. Availability and rest
    // injuryRamp = games played before the availability effect reaches full strength (0 = always full)
    const grid = sport === 'soccer' ? { injuryK: [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3], injuryRamp: [0, 15, 25] }
      : sport === 'hockey' ? { injuryK: [0, 0.25, 0.5, 1, 1.5, 2], injuryRamp: [0, 30, 45], goalieK: [0, 0.5, 1], restK: [0, 0.02, 0.04, 0.07, 0.1] }
      : sport === 'basketball' ? { injuryPts: [0, 5, 10, 15, 20, 25, 30, 40, 50], injuryRamp: [0, 30, 45, 60], restPts: [0, 0.5, 1, 1.5, 2, 3] }
      : { injuryPts: [0, 1, 2, 3, 4, 5, 6, 8, 10], injuryRamp: [0] };
    const zero = Object.fromEntries(Object.keys(grid).map(k => [k, 0]));
    const off = resultLL(sport, train, { ...base, ...zero });
    let best = null;
    for (const g of cart(grid)) { const r = resultLL(sport, train, { ...base, ...g }); if (!best || r.ll < best.ll) best = { ...r, g }; }
    // With few games to fit on, use half the fitted effect rather than trust it fully.
    if (best.n < 500) for (const k of ['injuryPts', 'injuryK']) if (best.g[k]) best.g[k] = best.g[k] / 2;
    Object.assign(P, best.g);
    console.log(`availability/rest: ${JSON.stringify(best.g)}  result log loss ${off.ll.toFixed(4)} -> ${best.ll.toFixed(4)} (${best.n} games)`);
    let cfg = { ...base, ...best.g };

    const withBox = train.filter(s => s.box);
    if (base.type === 'poisson') {
      // 2. Share of goals in the first half / period
      let p1 = 0, all = 0;
      for (const s of withBox) { const a = s.box.home.per, b = s.box.away.per; if (!a?.length || !b?.length) continue; p1 += a[0] + b[0]; all += s.g.hs + s.g.as; }
      if (all) { P.p1 = { share: +(p1 / all).toFixed(3) }; cfg = { ...cfg, p1: { ...base.p1, ...P.p1 } }; console.log('first-period share of goals:', P.p1.share); }
    }
    if (sport === 'soccer') {
      // 3. Corners and bookings
      for (const [kind, prefix, fn] of [['corners', 'co', lib.cornersOf], ['cards', 'cd', lib.cardsOf]]) {
        const has = train.filter(s => s.counts && s.box?.home.ts && s.box?.away.ts);
        const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
        const mh = mean(has.map(s => fn(s.box.home.ts))), ma = mean(has.map(s => fn(s.box.away.ts))), avg = (mh + ma) / 2;
        const fixed = { homeF: +(mh / avg).toFixed(3), awayF: +(ma / avg).toFixed(3) };
        const keysK = [`${prefix}_ov`, `${prefix}_un`, `${prefix}_h`, `${prefix}_d`, `${prefix}_a`, `${prefix}_h_ov`, `${prefix}_h_un`, `${prefix}_a_ov`, `${prefix}_a_un`];
        let b = null;
        for (const g of cart({ prior: [4, 8, 16, 32, 64], disp: [1, 1.1, 1.2, 1.35, 1.5] })) {
          const r = marketsLL(sport, has, { ...cfg, [kind]: { ...fixed, ...g } }, keysK, s => ({ counts: s.counts }));
          if (!b || r.ll < b.ll) b = { ...r, g };
        }
        P[kind] = { ...fixed, ...b.g }; cfg = { ...cfg, [kind]: P[kind] };
        console.log(`${kind}: ${JSON.stringify(P[kind])}  (${has.length} games, average ${(mh + ma).toFixed(2)} per game)`);
      }
    }
    if (base.type === 'normal') {
      // 4. Halves, quarters and team totals: shares and real spread around the model's numbers
      const acc = { h1: { mm: 0, pp: 0, at: 0, pt: 0, rows: [] }, q1: { mm: 0, pp: 0, at: 0, pt: 0, rows: [] } };
      let sqTeam = 0, nTeam = 0;
      for (const s of withBox) {
        const m = model.run(sport, s.home, s.away, s.avg, { cfg, avail: s.avail || undefined });
        sqTeam += (m.expHome - s.g.hs) ** 2 + (m.expAway - s.g.as) ** 2; nTeam += 2;
        const a = s.box.home.per, b = s.box.away.per; if (!a || !b || a.length < 4 || b.length < 4) continue;
        for (const [pk, n] of [['h1', 2], ['q1', 1]]) {
          const ha = a.slice(0, n).reduce((x, y) => x + y, 0), aa = b.slice(0, n).reduce((x, y) => x + y, 0), A = acc[pk];
          A.mm += m.expMargin * (ha - aa); A.pp += m.expMargin ** 2; A.at += ha + aa; A.pt += m.expTotal;
          A.rows.push([m.expMargin, m.expTotal, ha - aa, ha + aa]);
        }
      }
      P.sdTeam = +Math.sqrt(sqTeam / nTeam).toFixed(1);
      for (const pk of ['h1', 'q1']) {
        const A = acc[pk], ms = A.mm / A.pp, ts = A.at / A.pt;
        const rm = Math.sqrt(A.rows.reduce((s, r) => s + (r[2] - ms * r[0]) ** 2, 0) / A.rows.length), rt = Math.sqrt(A.rows.reduce((s, r) => s + (r[3] - ts * r[1]) ** 2, 0) / A.rows.length);
        P[pk] = { marginShare: +ms.toFixed(3), totalShare: +ts.toFixed(3), sdMargin: +rm.toFixed(1), sdTotal: +rt.toFixed(1) };
      }
      cfg = { ...cfg, sdTeam: P.sdTeam, h1: P.h1, q1: P.q1 };
      console.log('team-total spread:', P.sdTeam, '| 1st half:', JSON.stringify(P.h1), '| 1st quarter:', JSON.stringify(P.q1));
    }
    if (sport === 'basketball') {
      // 5. Player props: how much wider real stat lines are than the simple count model
      let b = null;
      for (const propDisp of [1, 1.1, 1.25, 1.4, 1.6, 1.8]) {
        let n = 0, ll = 0;
        for (const s of withBox) {
          if (!s.props) continue;
          const m = model.run(sport, s.home, s.away, s.avg, { cfg: { ...cfg, propDisp }, avail: s.avail || undefined, props: s.props });
          for (const p of m.props) {
            const pl = s.box[p.side].players.find(x => x.id === p.playerId); if (!pl) continue;
            const v = pl[{ Points: 'pts', Rebounds: 'reb', Assists: 'ast', '3-pointers made': 'tpm' }[p.stat]];
            if (v === p.line) continue;
            ll += LN(v > p.line ? p.pOver : p.pUnder); n++;
          }
        }
        if (!b || ll / n < b.ll) b = { ll: ll / n, n, propDisp };
      }
      P.propDisp = b.propDisp;
      console.log(`player props: extra spread ${b.propDisp} (log loss ${b.ll.toFixed(4)} over ${b.n} player lines; a coin flip scores 0.6931)`);
    }
  }
  fs.writeFileSync(path.join(__dirname, 'params.json'), JSON.stringify(params, null, 2));
  console.log('\nwrote params.json');
})();
