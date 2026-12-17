// Builds the data files the website reads (public/data/*.json): standings, results, each
// team's usual line-up, team stat rates, player stat lines and upcoming fixtures, for every
// league; then the cups (teams taken from their leagues) and one combined fixture list.
// The site then only needs one small live request per match (odds, injuries, line-ups).
// Run: node build-data.js            (all leagues)
//      node build-data.js nba eng.1  (chosen leagues; the rest keep their existing files)
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');

const { LEAGUES, CUPS } = require('./competitions');
const OUT = path.join(__dirname, 'public', 'data');
const BOXES = { baseball: 60 }, BOXES_DEFAULT = 20; // recent games per team to read player records from
const tennis = require('./tennis');
const propline = require('./propline');
const r3 = x => Math.round(x * 1000) / 1000;
const HORIZON = 8, CUP_HORIZON = 45; // days ahead to list fixtures
const ym = d => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
// Upcoming games of a competition: this month and next from the scoreboard, cut to the horizon.
async function upcoming(sport, key, days) {
  const now = new Date(), months = [ym(now), ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)))];
  const boards = await Promise.all(months.map(m => lib.get(`/site/v2/sports/${sport}/${key}/scoreboard?dates=${m}&limit=500`).catch(() => ({ events: [] }))));
  const out = [], seen = new Set();
  for (const ev of boards.flatMap(b => b.events || [])) {
    const comp = ev.competitions?.[0], t = new Date(ev.date).getTime();
    if (!comp || comp.status?.type?.state !== 'pre' || seen.has(ev.id) || t > Date.now() + days * 86400000) continue;
    seen.add(ev.id);
    const h = comp.competitors.find(c => c.homeAway === 'home'), a = comp.competitors.find(c => c.homeAway === 'away');
    if (h && a) out.push({ id: ev.id, d: ev.date, neutral: !!comp.neutralSite, h: h.team.id, a: a.team.id, hn: h.team.displayName, an: a.team.displayName });
  }
  return out.sort((x, y) => new Date(x.d) - new Date(y.d));
}

function parseEvents(events, teamId) {
  const played = [], upcoming = [];
  for (const ev of events || []) {
    const comp = ev.competitions?.[0]; if (!comp) continue;
    const me = comp.competitors?.find(c => c.team?.id === teamId), opp = comp.competitors?.find(c => c.team?.id !== teamId);
    if (!me || !opp) continue;
    const base = { id: ev.id, d: ev.date, ha: me.homeAway === 'home' ? 'h' : 'a', o: opp.team.id, on: opp.team.displayName };
    if (comp.status?.type?.completed) {
      const gf = lib.scoreOf(me), ga = lib.scoreOf(opp);
      if (gf !== null && ga !== null) played.push({ ...base, gf, ga });
    } else if (comp.status?.type?.state === 'pre') upcoming.push(base);
  }
  const byDate = (a, b) => new Date(a.d) - new Date(b.d);
  return { played: played.sort(byDate), upcoming: upcoming.sort(byDate) };
}

async function buildLeague(lg) {
  const cfg = model.SPORTS[lg.sport];
  let st = await lib.get(`/v2/sports/${lg.sport}/${lg.key}/standings`);
  // Out of season the feed can roll over to a season with no games (or no table) yet: then use the
  // most recent season that has been played.
  const anyPlayed = s => lib.collect(s).some(e => (e.stats || []).some(x => /^(wins|losses|gamesPlayed)$/.test(x.name) && x.value > 0));
  if (lg.sport !== 'soccer' && !anyPlayed(st)) {
    const y = new Date().getUTCFullYear();
    for (const year of [y, y - 1]) { const s2 = await lib.get(`/v2/sports/${lg.sport}/${lg.key}/standings?season=${year}`).catch(() => null); if (s2 && anyPlayed(s2)) { st = s2; break; } }
  }
  const seen = new Set(), teams = [];
  for (const e of lib.collect(st)) {
    if (!e.team || seen.has(e.team.id)) continue;
    seen.add(e.team.id);
    const s = {}; (e.stats || []).forEach(x => { if (x.name && typeof x.value === 'number') s[x.name] = x.value; });
    const w = s.wins || 0, l = s.losses || 0, t = s.ties || 0, otl = s.otLosses || 0, gp = s.gamesPlayed || w + l + t + otl;
    teams.push({ id: e.team.id, name: e.team.displayName, abbr: e.team.abbreviation, logo: e.team.logos?.[0]?.href || null, gp, w, l, t, otl, pf: s.pointsFor || 0, pa: s.pointsAgainst || 0,
      strength: gp ? r3(lg.sport === 'soccer' ? (3 * w + t) / (3 * gp) : (w + 0.5 * t) / gp) : 0.5 });
  }
  teams.sort((a, b) => a.name.localeCompare(b.name));

  // Schedules
  await lib.pool(teams, 6, async t => {
    const base = `/site/v2/sports/${lg.sport}/${lg.key}/teams/${t.id}/schedule`;
    const sc = await lib.get(base);
    let events = sc.events || [];
    // Out of season the default schedule is next year's: take the results from the season just finished.
    if (lg.sport !== 'soccer' && !events.some(e => e.competitions?.[0]?.status?.type?.completed) && sc.season?.year) {
      for (const year of [sc.season.year, sc.season.year - 1]) {
        const more = (await lib.get(`${base}?season=${year}&seasontype=2`).catch(() => ({ events: [] }))).events || [];
        if (more.some(e => e.competitions?.[0]?.status?.type?.completed)) { events = events.concat(more); break; }
      }
    }
    if (lg.sport === 'soccer') events = events.concat((await lib.get(base + '?fixture=true').catch(() => ({ events: [] }))).events || []);
    const { played, upcoming } = parseEvents(events, t.id);
    t.played = played; t.next = upcoming.slice(0, 3);
  });

  // Player records from each team's recent games (each game fetched once, cached on disk)
  const need = new Set(); teams.forEach(t => t.played.slice(-(BOXES[lg.sport] || BOXES_DEFAULT)).forEach(g => need.add(g.id)));
  const ids = [...need], sums = new Map();
  await lib.pool(ids, 6, async id => sums.set(id, await lib.summaryData(lg.key, lg.sport, id)));
  const statKeys = model.STATS[lg.sport].map(d => d[0]), lgs = Object.fromEntries(statKeys.map(k => [k, { sum: 0, n: 0 }]));
  for (const t of teams) {
    const boxes = [];
    for (const g of t.played.slice(-(BOXES[lg.sport] || BOXES_DEFAULT))) {
      const box = sums.get(g.id)?.box, me = box?.[t.id], opp = box?.[g.o];
      if (me) boxes.push({ ...me, opp: opp ? { ts: opp.ts, per: opp.per } : null });
    }
    const prof = lib.profile(lg.sport, boxes);
    if (prof) {
      prof.players = prof.players.map(p => ({ ...p, importance: r3(p.importance) }));
      if (prof.goalies) { if (prof.teamSv) prof.teamSv = r3(prof.teamSv); if (prof.teamRa9) prof.teamRa9 = r3(prof.teamRa9); prof.goalies = prof.goalies.map(g => ({ ...g, share: r3(g.share), ...(g.sv ? { sv: r3(g.sv) } : { ra9: r3(g.ra9), f: r3(g.f) }) })); }
      t.profile = prof;
    }
    t.counts = Object.fromEntries(statKeys.map(k => [k, lib.countInputs(boxes, k)]).filter(([, c]) => c.n >= 4));
    for (const b of boxes) for (const k of statKeys) if (b.ts?.[k] != null) { lgs[k].sum += b.ts[k]; lgs[k].n++; }
    t.props = lib.playerStats(lg.sport, boxes).map(({ wt, ...p }) => ({ ...p, stats: Object.fromEntries(Object.entries(p.stats).map(([k, v]) => [k, { n: v.n, mean: r3(v.mean), vr: r3(v.vr) }])) }));
    t.played = t.played.slice(-60).map(({ id, ...g }) => g); // event ids of finished games are not needed by the site
  }

  const fixtures = (await upcoming(lg.sport, lg.key, HORIZON)).filter(f => seen.has(f.h) && seen.has(f.a));

  const withGames = teams.filter(t => t.gp > 0);
  const gpSum = withGames.reduce((s, t) => s + t.gp, 0);
  return {
    ...lg, type: cfg.type, unit: cfg.unit, recentN: cfg.recentN, generated: new Date().toISOString(),
    leagueAvg: gpSum ? r3(withGames.reduce((s, t) => s + t.pf, 0) / gpSum) : null,
    statsAvg: Object.fromEntries(statKeys.filter(k => lgs[k].n >= 20).map(k => [k, r3(lgs[k].sum / lgs[k].n)])),
    fixtures: fixtures.slice(0, 80), teams,
  };
}

// Track record per league from the last backtest run, for display next to the picks.
function trackRecords() {
  try {
    const out = {};
    const read = f => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8')); } catch { return []; } };
    // Tennis has no bookmaker lines in the feed, so its record is accuracy and calibration only.
    for (const R of read('tennis-results.json')) if (R.n) out[R.key] = { games: 0, tested: R.n, winnerHit: r3(R.hit / R.n), bets: 0, roi: null, modelHit: null, marketHit: null,
      families: Object.fromEntries(Object.entries(R.families).map(([k, v]) => [k, { n: v.n, said: r3(v.p / v.n), hit: r3(v.hit / v.n) }])) };
    for (const R of read('backtest-results.json')) {
      const b = Object.values(R.books).reduce((s, x) => ({ bets: s.bets + x.bets, profit: s.profit + x.profit }), { bets: 0, profit: 0 });
      if (!R.n) continue;
      out[R.key] = { games: R.mk.n, tested: R.n, modelHit: R.mk.n ? r3(R.mk.modelHit / R.mk.n) : null, marketHit: R.mk.n ? r3(R.mk.mktHit / R.mk.n) : null, bets: b.bets, roi: b.bets ? r3(b.profit / b.bets) : null,
        families: Object.fromEntries(Object.entries(R.families).filter(([, v]) => v.n >= 20).map(([k, v]) => [k, { n: v.n, said: r3(v.p / v.n), hit: r3(v.hit / v.n) }])) };
    }
    return out;
  } catch { return {}; }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const want = process.argv.slice(2);
  const ok = [];
  for (const lg of LEAGUES) {
    const file = path.join(OUT, `${lg.key}.json`);
    if (want.length && !want.includes(lg.key)) { if (fs.existsSync(file)) ok.push(lg); continue; }
    try {
      const data = await buildLeague(lg);
      fs.writeFileSync(file, JSON.stringify(data));
      ok.push(lg);
      console.log(`${lg.name}: ${data.teams.length} teams, ${data.fixtures.length} fixtures, ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
    } catch (e) {
      console.log(`${lg.name}: FAILED (${e.message})${fs.existsSync(file) ? ', keeping the previous file' : ''}`);
      if (fs.existsSync(file)) ok.push(lg);
    }
  }
  // Cups: fixtures from the feed, teams (with everything known about them) from their leagues.
  const K = lib.strengths('live'), byTeam = new Map(), all = [], logos = new Map();
  for (const lg of ok) {
    const data = JSON.parse(fs.readFileSync(path.join(OUT, `${lg.key}.json`), 'utf8'));
    for (const t of data.teams) if (t.logo) logos.set(t.id, t.logo);
    for (const f of data.fixtures) all.push({ c: lg.key, id: f.id, d: f.d, h: f.h, a: f.a, hn: f.hn, an: f.an, n: f.neutral ? 1 : undefined });
    if (lg.sport === 'soccer') for (const t of data.teams) if (t.gp > 0) byTeam.set(t.id, { ...t, lg: lg.key, lgName: lg.name, avg: data.leagueAvg, k: K[lg.key] || 1, savg: data.statsAvg });
  }
  const cupsOk = [];
  for (const cup of CUPS) {
    if (want.length && !want.includes(cup.key) && !want.includes('cups')) { if (fs.existsSync(path.join(OUT, `${cup.key}.json`))) cupsOk.push(cup); continue; }
    try {
      const fx = await upcoming('soccer', cup.key, CUP_HORIZON);
      const rated = fx.filter(f => byTeam.has(f.h) && byTeam.has(f.a));
      const ids = new Set(rated.flatMap(f => [f.h, f.a]));
      const cfg = model.SPORTS.soccer;
      const data = { key: cup.key, sport: 'soccer', name: cup.name, cup: true, type: cfg.type, unit: cfg.unit, recentN: cfg.recentN, generated: new Date().toISOString(),
        hidden: fx.length - rated.length, fixtures: rated, teams: [...ids].map(id => byTeam.get(id)).sort((a, b) => a.name.localeCompare(b.name)) };
      fs.writeFileSync(path.join(OUT, `${cup.key}.json`), JSON.stringify(data));
      cupsOk.push(cup);
      console.log(`${cup.name}: ${rated.length} fixtures (${data.hidden} more involve a team from a league that is not covered), ${data.teams.length} teams`);
    } catch (e) { console.log(`${cup.name}: FAILED (${e.message})`); if (fs.existsSync(path.join(OUT, `${cup.key}.json`))) cupsOk.push(cup); }
  }
  // Tennis: players and their ratings instead of teams
  const tennisOk = [];
  if (!want.length || want.includes('tennis')) {
    try {
      const sets = await tennis.current();
      console.log(await propline.addTennisPrices(sets));
      for (const data of sets) {
        fs.writeFileSync(path.join(OUT, `${data.key}.json`), JSON.stringify(data)); tennisOk.push(data);
        console.log(`${data.name}: ${data.teams.length} players, ${data.fixtures.length} fixtures, ${(fs.statSync(path.join(OUT, `${data.key}.json`)).size / 1024).toFixed(0)} KB`);
      }
    } catch (e) { console.log(`Tennis: FAILED (${e.message})`); }
  }
  for (const t of tennis.TOURS) if (!tennisOk.some(x => x.key === t.key) && fs.existsSync(path.join(OUT, `${t.key}.json`))) tennisOk.push(JSON.parse(fs.readFileSync(path.join(OUT, `${t.key}.json`), 'utf8')));
  for (const data of tennisOk) for (const f of data.fixtures) all.push({ c: data.key, id: f.id, d: f.d, h: f.h, a: f.a, hn: f.hn, an: f.an, t: f.t });
  for (const cup of cupsOk) { const data = JSON.parse(fs.readFileSync(path.join(OUT, `${cup.key}.json`), 'utf8')); for (const f of data.fixtures) all.push({ c: cup.key, id: f.id, d: f.d, h: f.h, a: f.a, hn: f.hn, an: f.an, n: f.neutral ? 1 : undefined }); }
  all.sort((x, y) => new Date(x.d) - new Date(y.d));
  for (const f of all) { if (logos.has(f.h)) f.hl = logos.get(f.h); if (logos.has(f.a)) f.al = logos.get(f.a); } // team badges for the fixture list
  fs.writeFileSync(path.join(OUT, 'fixtures.json'), JSON.stringify(all));
  console.log(`${all.length} upcoming fixtures in total`);

  const comps = [...ok, ...cupsOk, ...tennisOk].map(c => ({ key: c.key, sport: c.sport, name: c.name, cup: !!c.from || undefined }));
  let params = {}; try { params = JSON.parse(fs.readFileSync(path.join(__dirname, 'params.json'), 'utf8')); } catch {}
  try { params.tennis = JSON.parse(fs.readFileSync(path.join(__dirname, 'tennis-params.json'), 'utf8')); } catch {}
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ generated: new Date().toISOString(), leagues: comps, params, track: trackRecords() }));
  fs.copyFileSync(path.join(__dirname, 'model.js'), path.join(__dirname, 'public', 'model.js'));
  // Stamp the scripts with a hash of their contents so phones load the new version as soon as the
  // page itself updates, instead of keeping an old cached copy for a while.
  const pub = f => path.join(__dirname, 'public', f), html = fs.readFileSync(pub('index.html'), 'utf8');
  const stamped = html.replace(/src="(app|model|ai)\.js(\?v=[^"]*)?"/g, (_, n) => `src="${n}.js?v=${require('crypto').createHash('sha1').update(fs.readFileSync(pub(n + '.js'))).digest('hex').slice(0, 10)}"`);
  if (stamped !== html) fs.writeFileSync(pub('index.html'), stamped);
  console.log('wrote public/data and public/model.js');
})();
