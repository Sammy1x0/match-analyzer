// Measures the settings for player availability, rest, team stat markets (corners, shots,
// rebounds, yards…), halves/quarters and player props on LAST season's games, and writes them to params.json (which model.js
// loads). This season is left untouched so backtest.js stays a fair test.
// Run: node tune-extras.js            (every sport)
//      node tune-extras.js baseball   (chosen sports; the others keep their settings)
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');

const { TUNE: LEAGUES } = require('./competitions');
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
  const only = process.argv.slice(2);
  let params = {}; if (only.length) { try { params = JSON.parse(fs.readFileSync(path.join(__dirname, 'params.json'), 'utf8')); } catch {} }
  for (const [sport, keys] of Object.entries(LEAGUES)) {
    if (only.length && !only.includes(sport)) continue;
    const base = model.SPORTS[sport];
    const train = [];
    for (const k of keys) train.push(...await lib.snapshots({ key: k, sport }, base, 'prev', m => process.stderr.write(m + '\n')));
    const P = (params[sport] = {});
    console.log(`\n=== ${sport}: ${train.length} games from last season, ${train.filter(s => s.avail).length} with player records ===`);

    // 1. Availability and rest
    // injuryRamp = games played before the availability effect reaches full strength (0 = always full)
    const grid = sport === 'soccer' ? { injuryK: [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3], injuryRamp: [0, 15, 25] }
      : sport === 'baseball' ? { injuryK: [0, 0.25, 0.5, 1], injuryRamp: [0], goalieK: [0, 0.25, 0.5, 0.75, 1] }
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
      const pn = base.p1.n || 1, first = a => a.slice(0, pn).reduce((x, y) => x + y, 0);
      for (const s of withBox) { const a = s.box.home.per, b = s.box.away.per; if (!a || !b || a.length < pn || b.length < pn) continue; p1 += first(a) + first(b); all += s.g.hs + s.g.as; }
      if (base.disp) {
        // Real spread of a team's runs around the model's number
        let sse = 0, sp = 0;
        for (const s of train) { const m = model.run(sport, s.home, s.away, s.avg, { cfg, avail: s.avail || undefined }); sse += (s.g.hs - m.expHome) ** 2 + (s.g.as - m.expAway) ** 2; sp += m.expHome + m.expAway; }
        P.disp = +Math.max(1, sse / sp).toFixed(2); cfg = { ...cfg, disp: P.disp }; console.log('spread of runs (variance / mean):', P.disp);
      }
      if (all) { P.p1 = { share: +(p1 / all).toFixed(3) }; cfg = { ...cfg, p1: { ...base.p1, ...P.p1 } }; console.log('first-period share of goals:', P.p1.share); }
    }
    // 3. Team stat markets: home/away tilt, how cautious the team rates are, and the real spread
    P.stats = {};
    for (const [k, name] of model.STATS[sport]) {
      const has = train.filter(s => s.counts?.[k] && s.box?.home.ts?.[k] != null && s.box?.away.ts?.[k] != null);
      if (has.length < 100) { console.log(`${name}: too few games (${has.length}), left at defaults`); continue; }
      const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
      const mh = mean(has.map(s => s.box.home.ts[k])), ma = mean(has.map(s => s.box.away.ts[k])), avg = (mh + ma) / 2;
      const fixed = { homeF: +(mh / avg).toFixed(3), awayF: +(ma / avg).toFixed(3) };
      let b = null;
      for (const prior of [4, 8, 16, 32, 64]) {
        let sse = 0, sp = 0;
        for (const s of has) {
          const m = model.run(sport, s.home, s.away, s.avg, { cfg: { ...cfg, stats: { [k]: { ...fixed, prior, disp: 1 } } }, counts: { [k]: s.counts[k] } });
          const e = m.stats[k]; sse += (s.box.home.ts[k] - e.home) ** 2 + (s.box.away.ts[k] - e.away) ** 2; sp += e.home + e.away;
        }
        if (!b || sse < b.sse) b = { sse, prior, disp: +Math.max(1, sse / sp).toFixed(2) };
      }
      P.stats[k] = { ...fixed, prior: b.prior, disp: b.disp };
      console.log(`${name}: ${JSON.stringify(P.stats[k])}  (${has.length} games, average ${(mh + ma).toFixed(1)} per game)`);
    }
    cfg = { ...cfg, stats: P.stats };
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
    // 5. Player props, per stat: is the recent average too high or low, and how much wider
    //    real stat lines are than the simple count model
    {
      const pass = (c, each) => { for (const s of withBox) { const m = model.run(sport, s.home, s.away, s.avg, { cfg: c, avail: s.avail || undefined, props: s.props }); for (const p of m.props || []) { const v = lib.propActual(sport, s.box[p.side], p); if (v != null) each(p, v); } } };
      const tot = {};
      pass({ ...cfg, propDisp: 1, propMean: {} }, (p, v) => { const t = (tot[p.sk] ||= { a: 0, m: 0, n: 0 }); t.a += v; t.m += p.mean; t.n++; });
      P.propMean = {}; P.propDisp = {};
      for (const [sk, t] of Object.entries(tot)) if (t.n >= 200) P.propMean[sk] = +Math.max(0.6, Math.min(1.2, t.a / t.m)).toFixed(3);
      const best = {};
      for (const mult of [0.4, 0.55, 0.7, 0.85, 1, 1.25, 1.5, 2, 2.5, 3, 4]) {
        const acc = {};
        pass({ ...cfg, propDisp: mult, propMean: P.propMean }, (p, v) => { if (v === p.line) return; const t = (acc[p.sk] ||= { ll: 0, n: 0 }); t.ll += LN(v > p.line ? p.pOver : p.pUnder); t.n++; });
        for (const [sk, t] of Object.entries(acc)) if (t.n >= 200 && (!best[sk] || t.ll / t.n < best[sk].ll)) best[sk] = { ll: t.ll / t.n, n: t.n, mult };
      }
      for (const [sk, label] of model.PROPS[sport]) if (best[sk]) { P.propDisp[sk] = best[sk].mult; console.log(`prop ${label}: average x${P.propMean[sk] ?? 1}, spread x${best[sk].mult}  (log loss ${best[sk].ll.toFixed(4)} over ${best[sk].n} lines; a coin flip scores 0.6931)`); }
    }
  }
  fs.writeFileSync(path.join(__dirname, 'params.json'), JSON.stringify(params, null, 2));
  console.log('\nwrote params.json');
})();
