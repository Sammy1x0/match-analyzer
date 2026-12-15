// Builds the data files the website reads (public/data/*.json): standings, results, each
// team's usual line-up, corner/card rates, player stat lines and upcoming fixtures.
// The site then only needs one small live request per match (odds, injuries, line-ups).
// Run: node build-data.js            (all leagues)
//      node build-data.js nba eng.1  (chosen leagues; the rest keep their existing files)
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');

const LEAGUES = [
  { key: 'eng.1', sport: 'soccer', name: 'Premier League (England)' },
  { key: 'esp.1', sport: 'soccer', name: 'La Liga (Spain)' },
  { key: 'ita.1', sport: 'soccer', name: 'Serie A (Italy)' },
  { key: 'ger.1', sport: 'soccer', name: 'Bundesliga (Germany)' },
  { key: 'fra.1', sport: 'soccer', name: 'Ligue 1 (France)' },
  { key: 'uefa.champions', sport: 'soccer', name: 'UEFA Champions League' },
  { key: 'eng.2', sport: 'soccer', name: 'Championship (England)' },
  { key: 'ned.1', sport: 'soccer', name: 'Eredivisie (Netherlands)' },
  { key: 'por.1', sport: 'soccer', name: 'Primeira Liga (Portugal)' },
  { key: 'usa.1', sport: 'soccer', name: 'MLS (USA)' },
  { key: 'nba', sport: 'basketball', name: 'NBA' },
  { key: 'nfl', sport: 'football', name: 'NFL' },
  { key: 'nhl', sport: 'hockey', name: 'NHL' },
];
const OUT = path.join(__dirname, 'public', 'data');
const BOXES = 20; // recent games per team to read player records from
const r3 = x => Math.round(x * 1000) / 1000;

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
  const st = await lib.get(`/v2/sports/${lg.sport}/${lg.key}/standings`);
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
    let events = (await lib.get(base)).events || [];
    if (lg.sport === 'soccer') events = events.concat((await lib.get(base + '?fixture=true').catch(() => ({ events: [] }))).events || []);
    const { played, upcoming } = parseEvents(events, t.id);
    t.played = played; t.next = upcoming.slice(0, 3);
  });

  // Player records from each team's recent games (each game fetched once, cached on disk)
  const need = new Set(); teams.forEach(t => t.played.slice(-BOXES).forEach(g => need.add(g.id)));
  const ids = [...need], sums = new Map();
  await lib.pool(ids, 6, async id => sums.set(id, await lib.summaryData(lg.key, lg.sport, id)));
  const lgc = { co: 0, cd: 0, n: 0 };
  for (const t of teams) {
    const boxes = [];
    for (const g of t.played.slice(-BOXES)) {
      const box = sums.get(g.id)?.box, me = box?.[t.id], opp = box?.[g.o];
      if (me) boxes.push({ ...me, opp: opp ? { ts: opp.ts, per: opp.per } : null });
    }
    const prof = lib.profile(lg.sport, boxes);
    if (prof) {
      prof.players = prof.players.map(p => ({ ...p, importance: r3(p.importance) }));
      if (prof.goalies) { prof.teamSv = r3(prof.teamSv); prof.goalies = prof.goalies.map(g => ({ ...g, share: r3(g.share), sv: r3(g.sv) })); }
      t.profile = prof;
    }
    if (lg.sport === 'soccer') {
      t.counts = { corners: lib.countInputs(boxes, lib.cornersOf), cards: lib.countInputs(boxes, lib.cardsOf) };
      for (const b of boxes) if (b.ts) { lgc.co += b.ts.co; lgc.cd += lib.cardsOf(b.ts); lgc.n++; }
    }
    if (lg.sport === 'basketball') t.props = lib.playerStats(lg.sport, boxes).map(p => ({ ...p, mpg: r3(p.mpg), stats: Object.fromEntries(Object.entries(p.stats).map(([k, v]) => [k, { n: v.n, mean: r3(v.mean), vr: r3(v.vr) }])) }));
    t.played = t.played.map(({ id, ...g }) => g); // event ids of finished games are not needed by the site
  }

  // Upcoming fixtures, next 8 days (the feed only accepts one day per request)
  const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
  const days = Array.from({ length: 8 }, (_, i) => ymd(new Date(Date.now() + i * 86400000)));
  const boards = await Promise.all(days.map(d => lib.get(`/site/v2/sports/${lg.sport}/${lg.key}/scoreboard?dates=${d}`).catch(() => ({ events: [] }))));
  const fixtures = [], fseen = new Set();
  for (const ev of boards.flatMap(b => b.events || [])) {
    const comp = ev.competitions?.[0];
    if (!comp || comp.status?.type?.state !== 'pre' || fseen.has(ev.id)) continue;
    fseen.add(ev.id);
    const h = comp.competitors.find(c => c.homeAway === 'home'), a = comp.competitors.find(c => c.homeAway === 'away');
    if (h && a) fixtures.push({ id: ev.id, d: ev.date, neutral: !!comp.neutralSite, h: h.team.id, a: a.team.id });
  }
  fixtures.sort((x, y) => new Date(x.d) - new Date(y.d));

  const withGames = teams.filter(t => t.gp > 0);
  const gpSum = withGames.reduce((s, t) => s + t.gp, 0);
  return {
    ...lg, type: cfg.type, unit: cfg.unit, recentN: cfg.recentN, generated: new Date().toISOString(),
    leagueAvg: gpSum ? r3(withGames.reduce((s, t) => s + t.pf, 0) / gpSum) : null,
    countsAvg: lgc.n ? { corners: r3(lgc.co / lgc.n), cards: r3(lgc.cd / lgc.n) } : null,
    fixtures: fixtures.slice(0, 60), teams,
  };
}

// Track record per league from the last backtest run, for display next to the picks.
function trackRecords() {
  try {
    const out = {};
    for (const R of JSON.parse(fs.readFileSync(path.join(__dirname, 'backtest-results.json'), 'utf8'))) {
      const b = Object.values(R.books).reduce((s, x) => ({ bets: s.bets + x.bets, profit: s.profit + x.profit }), { bets: 0, profit: 0 });
      out[R.key] = { games: R.mk.n, modelHit: r3(R.mk.modelHit / R.mk.n), marketHit: r3(R.mk.mktHit / R.mk.n), bets: b.bets, roi: b.bets ? r3(b.profit / b.bets) : null,
        families: Object.fromEntries(Object.entries(R.families).map(([k, v]) => [k, { n: v.n, said: r3(v.p / v.n), hit: r3(v.hit / v.n) }])) };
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
  let params = {}; try { params = JSON.parse(fs.readFileSync(path.join(__dirname, 'params.json'), 'utf8')); } catch {}
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify({ generated: new Date().toISOString(), leagues: ok, params, track: trackRecords() }));
  fs.copyFileSync(path.join(__dirname, 'model.js'), path.join(__dirname, 'public', 'model.js'));
  console.log('wrote public/data and public/model.js');
})();
