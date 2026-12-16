// Shared data layer: feed access, per-game player records, and player-availability maths.
// Used by the data build (current teams) and by the backtest/tuning scripts (past matches).
const fs = require('fs');
const path = require('path');

const ESPN = 'https://site.api.espn.com/apis';
const CACHE = path.join(__dirname, '.cache');
fs.mkdirSync(CACHE, { recursive: true });

async function get(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(ESPN + url, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}
const collect = (node, out = []) => { if (node?.standings?.entries) out.push(...node.standings.entries); (node?.children || []).forEach(c => collect(c, out)); return out; };
const scoreOf = c => { const s = c.score; const v = s && typeof s === 'object' ? s.value : Number(s); return Number.isFinite(v) ? v : null; };
const amToDec = am => (Number.isFinite(am) && am !== 0 ? (am > 0 ? 1 + am / 100 : 1 + 100 / -am) : null);
const num = v => { const n = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };
const mmss = s => { const [m, sec] = String(s || '').split(':').map(Number); return Number.isFinite(m) ? m + (Number.isFinite(sec) ? sec / 60 : 0) : 0; };

// How many past games define a team's "usual" line-up, and the fewest needed to say anything.
const VERSION = 3; // bump when the per-game record below gains fields: older cache files are refetched
const WINDOW = { basketball: 15, hockey: 15, soccer: 10, football: 6, baseball: 60 };
const MIN_WINDOW = { basketball: 4, hockey: 4, soccer: 4, football: 3, baseball: 10 };
const innings = s => { const [a, b] = String(s || '0').split('.'); return (num(a) || 0) + (num(b) || 0) / 3; }; // "5.2" = five and two thirds

// ---------- Completed games of a season ----------
// which: 'cur' (this season, always refetched) or 'prev' (last season, cached on disk)
async function loadGames(key, sport, which = 'cur') {
  const file = path.join(CACHE, `gamesid-${key}-${which}.json`);
  if (which === 'prev' && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const st = await get(`/v2/sports/${sport}/${key}/standings`);
  const ids = [...new Set(collect(st).map(e => e.team?.id).filter(Boolean))];
  const base = id => `/site/v2/sports/${sport}/${key}/teams/${id}/schedule`;
  const first = await get(base(ids[0])), curYear = first.season.year;
  // Out of season the default schedule is next year's, with nothing played yet: then "this season" is the one just finished.
  const off = sport !== 'soccer' && !(first.events || []).some(e => e.competitions?.[0]?.status?.type?.completed);
  let year = which === 'prev' ? curYear - 1 : null;
  if (off) {
    // Normally the season just finished is curYear; if the feed has already rolled over to a season
    // with nothing played yet, step back one.
    const probe = await get(base(ids[0]) + `?season=${curYear}&seasontype=2`).catch(() => ({}));
    const last = (probe.events || []).some(e => e.competitions?.[0]?.status?.type?.completed) ? curYear : curYear - 1;
    year = which === 'prev' ? last - 1 : last;
  }
  const qs = [year ? `season=${year}` : '', sport === 'soccer' ? '' : 'seasontype=2'].filter(Boolean).join('&');
  const games = new Map();
  await pool(ids, 6, async id => {
    const sc = await get(base(id) + (qs ? '?' + qs : ''));
    for (const ev of sc.events || []) {
      const c = ev.competitions?.[0];
      if (!c?.status?.type?.completed || c.neutralSite || games.has(ev.id)) continue;
      const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      const hs = h && scoreOf(h), as = a && scoreOf(a);
      if (hs == null || as == null) continue;
      games.set(ev.id, { id: ev.id, date: ev.date, home: h.team.id, away: a.team.id, hs, as });
    }
  });
  const out = [...games.values()].sort((x, y) => new Date(x.date) - new Date(y.date));
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// Every finished game of a cup season, read month by month from the scoreboard.
async function loadCupGames(key, which = 'cur') {
  const file = path.join(CACHE, `cupgames-${key}-${which}.json`);
  if (which === 'prev' && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const season = (await get(`/site/v2/sports/soccer/${key}/scoreboard`)).leagues?.[0]?.season;
  const start = new Date(season.startDate), months = [];
  // This season: from its first month to now. Last season: the twelve months before that.
  const from = which === 'prev' ? new Date(Date.UTC(start.getUTCFullYear() - 1, start.getUTCMonth(), 1)) : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const to = which === 'prev' ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1)) : new Date(Date.now() + 86400000);
  for (let d = from; d < to; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  const games = new Map();
  await pool(months, 4, async m => {
    const sb = await get(`/site/v2/sports/soccer/${key}/scoreboard?dates=${m}&limit=500`).catch(() => ({ events: [] }));
    for (const ev of sb.events || []) {
      const c = ev.competitions?.[0];
      if (!c?.status?.type?.completed || games.has(ev.id)) continue;
      const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      const hs = h && scoreOf(h), as = a && scoreOf(a);
      if (hs == null || as == null) continue;
      games.set(ev.id, { id: ev.id, date: ev.date, home: h.team.id, away: a.team.id, hs, as, neutral: !!c.neutralSite });
    }
  });
  const out = [...games.values()].sort((x, y) => new Date(x.date) - new Date(y.date));
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// ---------- One game's summary -> bookmaker lines + who played + team stats ----------
function extractOdds(sum) {
  const pc = (sum.pickcenter || [])[0];
  if (!pc) return null;
  return {
    provider: pc.provider?.name || null,
    h: amToDec(num(pc.homeTeamOdds?.moneyLine)), a: amToDec(num(pc.awayTeamOdds?.moneyLine)), d: amToDec(num(pc.drawOdds?.moneyLine)),
    total: num(pc.overUnder), ov: amToDec(num(pc.overOdds)), un: amToDec(num(pc.underOdds)),
    spread: num(pc.spread), sp_h: amToDec(num(pc.homeTeamOdds?.spreadOdds)), sp_a: amToDec(num(pc.awayTeamOdds?.spreadOdds)),
  };
}
// Drops zero stat fields so the cache stays small; a missing field reads as 0.
const lean = o => { for (const k of Object.keys(o)) if (o[k] === 0 && k !== 'w' && k !== 'prod') delete o[k]; return o; };

// Per team: players [{id, n, pos, w, prod, ...stats}] where w = playing-time weight in this
// game and prod = box-score production. Hockey also gets goalies [{id, n, toi, sa, sv}];
// American football gets sp = passers, runners and receivers with their yardage.
function extractPlayers(sport, sum) {
  const out = {};
  if (sport === 'soccer') {
    for (const r of sum.rosters || []) {
      if (!r.team?.id || !Array.isArray(r.roster) || !r.roster.length) continue;
      const stat = (e, name) => { const x = (e.stats || []).find(y => y.name === name); return x ? num(x.value) || 0 : 0; };
      out[r.team.id] = { players: r.roster.filter(e => e.athlete?.id).map(e => {
        const pos = e.position?.abbreviation || '', g = stat(e, 'totalGoals'), a = stat(e, 'goalAssists');
        return lean({ id: e.athlete.id, n: e.athlete.displayName, pos,
          w: e.starter ? 1 : 0.3, // in the XI, or only on the bench
          prod: g + a, g, a, sh: stat(e, 'totalShots'), sot: stat(e, 'shotsOnTarget'), fc: stat(e, 'foulsCommitted'),
          cd: stat(e, 'yellowCards') + stat(e, 'redCards'), sv: pos === 'G' ? stat(e, 'saves') || Math.max(0, stat(e, 'shotsFaced') - stat(e, 'goalsConceded')) : 0 });
      }) };
    }
    return out;
  }
  for (const t of sum.boxscore?.players || []) {
    if (!t.team?.id) continue;
    const team = { players: [] }, sp = new Map();
    for (const g of t.statistics || []) {
      const L = g.labels || g.names || [];
      const ix = name => L.indexOf(name);
      const val = (a, name) => { const i = ix(name); return i >= 0 ? num(a.stats?.[i]) || 0 : 0; };
      for (const a of g.athletes || []) {
        if (!a.athlete?.id || a.didNotPlay || !a.stats?.length) continue;
        const base = { id: a.athlete.id, n: a.athlete.displayName, pos: a.athlete.position?.abbreviation || '' };
        if (sport === 'baseball') {
          const st = a.starter ? 1 : 0;
          if ((g.type || g.name) === 'pitching') { const ip = innings(a.stats[ix('IP')]); (team.goalies ||= []).push(lean({ id: base.id, n: base.n, toi: ip, st, r: val(a, 'R'), pk: val(a, 'K'), pha: val(a, 'H'), per: val(a, 'ER') })); }
          else { const w = val(a, 'AB') + val(a, 'BB'); if (w > 0 || st) team.players.push(lean({ ...base, w, prod: val(a, 'H') + val(a, 'BB') + val(a, 'HR'), st, hit: val(a, 'H'), run: val(a, 'R'), rbi: val(a, 'RBI'), hr: val(a, 'HR') })); }
        } else if (sport === 'basketball') {
          const w = val(a, 'MIN'); if (w <= 0) continue;
          const tpm = num(String(a.stats[ix('3PT')] || '').split('-')[0]) || 0;
          team.players.push(lean({ ...base, w, prod: Math.max(0, val(a, 'PTS') + 0.7 * val(a, 'REB') + 0.7 * val(a, 'AST') + val(a, 'STL') + val(a, 'BLK') - val(a, 'TO')),
            pts: val(a, 'PTS'), reb: val(a, 'REB'), ast: val(a, 'AST'), tpm, stl: val(a, 'STL'), blk: val(a, 'BLK'), to: val(a, 'TO') }));
        } else if (sport === 'hockey') {
          if (g.name === 'goalies') { const toi = mmss(a.stats[ix('TOI')]); if (toi > 0) (team.goalies ||= []).push({ id: base.id, n: base.n, toi, sa: val(a, 'SA'), sv: val(a, 'SV') }); }
          else { const w = mmss(a.stats[ix('TOI')]); if (w > 0) team.players.push(lean({ ...base, w, prod: val(a, 'G') + val(a, 'A'), g: val(a, 'G'), a: val(a, 'A'), sog: val(a, 'S') })); }
        } else if (sport === 'football') {
          const e = sp.get(base.id) || { ...base }; sp.set(base.id, e);
          if (g.name === 'passing') {
            const [cmp, att] = String(a.stats[ix('C/ATT')] || '').split('/').map(x => num(x) || 0);
            if (att > 0) team.players.push({ ...base, pos: 'QB', w: att, prod: 0 });
            e.cmp = cmp; e.att = att; e.pyd = val(a, 'YDS'); e.ptd = val(a, 'TD');
          } else if (g.name === 'rushing') { e.car = val(a, 'CAR'); e.ryd = val(a, 'YDS'); e.td = (e.td || 0) + val(a, 'TD'); }
          else if (g.name === 'receiving') { e.rec = val(a, 'REC'); e.recyd = val(a, 'YDS'); e.td = (e.td || 0) + val(a, 'TD'); }
        }
      }
    }
    if (sport === 'football') {
      team.players.sort((x, y) => y.w - x.w); team.players = team.players.slice(0, 1); // the quarterback who took most of the throws
      team.sp = [...sp.values()].filter(e => e.att || e.car || e.rec).map(lean);
    }
    if (team.players.length) out[t.team.id] = team;
  }
  return out;
}

// Which feed statistic each team stat comes from.
const TEAM_STATS = {
  soccer: { co: 'wonCorners', yc: 'yellowCards', rc: 'redCards', sh: 'totalShots', sot: 'shotsOnTarget', fo: 'foulsCommitted', of: 'offsides', sv: 'saves', tk: 'totalTackles' },
  hockey: { sh: 'shotsTotal', ht: 'hits', bk: 'blockedShots', pim: 'penaltyMinutes' },
  basketball: { reb: 'totalRebounds', ast: 'assists', tpm: 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', to: 'totalTurnovers', stl: 'steals', blk: 'blocks' },
  baseball: { hit: 'batting.hits', hr: 'batting.homeRuns', so: 'batting.strikeouts', bb: 'batting.walks' },
  football: { yds: 'totalYards', pyd: 'netPassingYards', ryd: 'rushingYards', fd: 'firstDowns', to: 'turnovers' },
};
// Players plus, per team: ts = team stats, per = points by period.
function extractBox(sport, sum) {
  const out = extractPlayers(sport, sum);
  const ensure = id => (out[id] ||= { players: [] });
  for (const t of sum.boxscore?.teams || []) {
    if (!t.team?.id || !t.statistics?.length) continue;
    const ts = {};
    for (const [k, name] of Object.entries(TEAM_STATS[sport])) {
      const [grp, nm] = name.includes('.') ? name.split('.') : [null, name]; // baseball nests its stats in batting / pitching groups
      const x = (grp ? t.statistics.find(y => y.name === grp)?.stats || [] : t.statistics).find(y => y.name === nm);
      const v = x ? num(x.displayValue) : null; if (v !== null) ts[k] = v;
    }
    if (sport === 'soccer' && ts.yc != null) ts.cd = ts.yc + (ts.rc || 0);
    if (Object.keys(ts).length) ensure(t.team.id).ts = ts;
  }
  for (const c of sum.header?.competitions?.[0]?.competitors || []) {
    const per = (c.linescores || []).map(l => num(l.displayValue)).filter(v => v !== null);
    if (c.id && per.length) ensure(c.id).per = per;
  }
  return out;
}

// Cached on disk for finished games. Returns null if the feed could not be reached.
async function summaryData(key, sport, id) {
  const file = path.join(CACHE, `sum-${key}-${id}.json`);
  if (fs.existsSync(file)) { try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (c.v === VERSION) return c; } catch { /* unreadable: refetch */ } }
  let sum;
  try { sum = await get(`/site/v2/sports/${sport}/${key}/summary?event=${id}`); } catch { return null; }
  const out = { v: VERSION, odds: extractOdds(sum), box: extractBox(sport, sum) };
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// ---------- A team's usual line-up, from its recent games ----------
// boxes: that team's entries from extractBox, oldest first. Returns null if too few games.
function profile(sport, boxes) {
  const recent = boxes.filter(Boolean).slice(-WINDOW[sport]);
  if (recent.length < MIN_WINDOW[sport]) return null;
  const by = new Map();
  for (const b of recent) for (const p of b.players) {
    const e = by.get(p.id) || { id: p.id, name: p.n, pos: p.pos, w: 0, prod: 0, games: 0 };
    e.w += p.w; e.prod += p.prod; e.games++; e.name = p.n; if (p.pos) e.pos = p.pos;
    by.set(p.id, e);
  }
  const all = [...by.values()];
  const W = all.reduce((s, p) => s + p.w, 0), P = all.reduce((s, p) => s + p.prod, 0);
  if (!W) return null;
  // Importance = share of the team's usual output this player accounts for (half playing time, half production).
  for (const p of all) p.importance = P > 0 ? 0.5 * p.w / W + 0.5 * p.prod / P : p.w / W;
  const players = all.filter(p => p.importance >= 0.015).sort((a, b) => b.importance - a.importance)
    .map(p => ({ id: p.id, name: p.name, pos: p.pos, importance: p.importance, games: p.games }));
  const prof = { n: recent.length, players };
  if (sport === 'baseball') {
    // Starting pitchers: runs allowed per inning, pulled toward the whole staff's rate, as a ratio to that rate.
    const ps = new Map(); let R = 0, IP = 0, starts = 0;
    for (const b of recent) for (const g of b.goalies || []) {
      R += g.r || 0; IP += g.toi || 0;
      if (!g.st) continue;
      const e = ps.get(g.id) || { id: g.id, name: g.n, ip: 0, r: 0, starts: 0 }; e.ip += g.toi || 0; e.r += g.r || 0; e.starts++; starts++; ps.set(g.id, e);
    }
    const rate = IP ? R / IP : 0.5, PRIOR = 50;
    prof.teamRa9 = rate * 9;
    prof.goalies = [...ps.values()].sort((a, b) => b.starts - a.starts).slice(0, 8).map(g => { const r = (g.r + PRIOR * rate) / (g.ip + PRIOR); return { id: g.id, name: g.name, share: g.starts / (starts || 1), starts: g.starts, ra9: r * 9, f: r / rate }; });
  }
  if (sport === 'hockey') {
    const gs = new Map();
    for (const b of recent) for (const g of b.goalies || []) { const e = gs.get(g.id) || { id: g.id, name: g.n, toi: 0, sa: 0, sv: 0 }; e.toi += g.toi; e.sa += g.sa; e.sv += g.sv; gs.set(g.id, e); }
    const list = [...gs.values()].sort((a, b) => b.toi - a.toi);
    const SA = list.reduce((s, g) => s + g.sa, 0), SV = list.reduce((s, g) => s + g.sv, 0);
    // Save rates pulled toward a typical .900 so a hot or cold fortnight doesn't dominate.
    const PRIOR = 300, LG = 0.9;
    prof.teamSv = (SV + PRIOR * LG) / (SA + PRIOR);
    prof.goalies = list.map(g => ({ id: g.id, name: g.name, share: g.toi / (list.reduce((s, x) => s + x.toi, 0) || 1), sv: (g.sv + PRIOR * LG) / (g.sa + PRIOR), shots: g.sa }));
  }
  return prof;
}

const model = require('./model');
const { missingShare, goalieFactor } = model;
// Who actually played in a finished game, as an availability map (used by the backtest).
function availFromBox(sport, box) {
  const a = {};
  for (const p of box?.players || []) a[p.id] = sport === 'soccer' ? p.w : 1;
  return a;
}
const startingGoalie = box => (box?.goalies || []).slice().sort((x, y) => (y.st || 0) - (x.st || 0) || y.toi - x.toi)[0]?.id || null;

// ---------- Team stat inputs, player stat lines ----------
// boxes: a team's past entries, each with .opp = the opponent's entry from the same game.
// Returns what the team produced (f) and allowed (a) of stat k over n games.
function countInputs(boxes, k) {
  const o = { f: 0, a: 0, n: 0 };
  for (const b of boxes) if (b?.ts?.[k] != null && b.opp?.ts?.[k] != null) { o.f += b.ts[k]; o.a += b.opp.ts[k]; o.n++; }
  return o;
}
// A player's value for a prop stat in one game's record.
function statVal(sport, p, sk) {
  if (sk === 'pra') return (p.pts || 0) + (p.reb || 0) + (p.ast || 0);
  if (sport === 'hockey' && sk === 'pts') return (p.g || 0) + (p.a || 0);
  return p[sk] || 0;
}
const PROP_MIN_GAMES = { basketball: 5, hockey: 5, soccer: 4, football: 3, baseball: 15 };
const PROP_PLAYERS = { basketball: 8, hockey: 14, soccer: 14, football: 9, baseball: 17 };
const KEEPER_STATS = ['sv', 'pk', 'pha', 'per']; // stats that belong to a goalie or a starting pitcher
// Recent per-game stat lines for a team's main players. Soccer counts only games the player
// started, so those props read "if he starts". Hockey goalies count games they played in full.
function playerStats(sport, boxes) {
  const by = new Map();
  const add = (p, wt, goalie) => { const e = by.get(p.id) || { id: p.id, name: p.n, pos: goalie ? (sport === 'baseball' ? 'SP' : 'G') : p.pos || '', wt: 0, log: [], goalie }; e.wt += wt; e.log.push(p); e.name = p.n; by.set(p.id, e); };
  for (const b of boxes.filter(Boolean).slice(-WINDOW[sport])) {
    if (sport === 'soccer') { for (const p of b.players) if (p.w === 1) add(p, 1); }
    else if (sport === 'baseball') { for (const p of b.players) if (p.st) add(p, 1); for (const g of b.goalies || []) if (g.st) add(g, 100, true); }
    else if (sport === 'football') { for (const p of b.sp || []) add(p, (p.att || 0) + (p.car || 0) + (p.rec || 0)); }
    else { for (const p of b.players) add(p, p.w); if (sport === 'hockey') for (const g of b.goalies || []) if (g.toi >= 50) add(g, g.toi, true); }
  }
  const out = [];
  for (const e of by.values()) {
    if (e.log.length < (e.goalie ? 3 : PROP_MIN_GAMES[sport])) continue;
    const stats = {};
    for (const [sk, , , minMean] of model.PROPS[sport]) {
      if (KEEPER_STATS.includes(sk) ? !(e.goalie || (sport === 'soccer' && e.pos === 'G')) : e.goalie) continue;
      const v = e.log.map(x => statVal(sport, x, sk)), n = v.length, mean = v.reduce((a, b) => a + b, 0) / n;
      if (mean >= minMean) stats[sk] = { n, mean, vr: v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) };
    }
    if (Object.keys(stats).length) out.push({ id: e.id, name: e.name, pos: e.pos, wt: e.wt, goalie: e.goalie || undefined, stats });
  }
  return out.sort((a, b) => b.wt - a.wt).slice(0, PROP_PLAYERS[sport]);
}
// What a player actually did in a finished game, or null if the prop does not apply
// (did not play; soccer: did not start; goalie: did not play the full game).
function propActual(sport, box, p) {
  if (!box) return null;
  if (sport === 'hockey' && p.sk === 'sv') { const g = (box.goalies || []).find(x => x.id === p.playerId); return g && g.toi >= 50 ? g.sv : null; }
  if (sport === 'baseball') { // batters and pitchers only when they started
    const pl = (KEEPER_STATS.includes(p.sk) ? box.goalies || [] : box.players).find(x => x.id === p.playerId);
    return pl && pl.st ? pl[p.sk] || 0 : null;
  }
  const pl = (sport === 'football' ? box.sp || [] : box.players).find(x => x.id === p.playerId);
  if (!pl || (sport === 'soccer' && pl.w !== 1)) return null;
  return statVal(sport, pl, p.sk);
}

// League strength multipliers for cup ties between teams from different leagues (see strength.js).
function strengths(which) { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'strength.json'), 'utf8'))[which] || {}; } catch { return {}; } }

// ---------- Walk-forward snapshots: what was known before each game ----------
// comp: {key, sport} for a league, or {key, sport, from: [league keys]} for a cup, whose teams
// are rated from their own league's games up to that date.
// Returns [{g, home, away, avg, odds, avail, counts, props, box, neutral}] for games where both
// teams have enough history. box = what actually happened (for settling); the rest was known beforehand.
async function snapshots(comp, cfg, which = 'cur', log = () => {}) {
  const sport = comp.sport, cup = !!comp.from, K = cup ? strengths('backtest') : null;
  const stream = [];
  for (const lk of comp.from || [comp.key]) {
    const gs = await loadGames(lk, sport, which);
    log(`${lk} ${which}: ${gs.length} games, loading player records…`);
    const sums = await pool(gs, 8, g => summaryData(lk, sport, g.id));
    gs.forEach((g, i) => stream.push({ g, s: sums[i], lk, feed: true, target: !cup }));
  }
  if (cup) {
    const gs = await loadCupGames(comp.key, which);
    log(`${comp.key} ${which}: ${gs.length} cup games, loading player records…`);
    const sums = await pool(gs, 8, g => summaryData(comp.key, sport, g.id));
    gs.forEach((g, i) => stream.push({ g, s: sums[i], lk: null, feed: false, target: true }));
  }
  stream.sort((x, y) => new Date(x.g.date) - new Date(y.g.date));

  const hist = new Map(), boxes = new Map(), last = new Map(), teamLg = new Map(), Ls = new Map(), out = [];
  const lgOf = lk => { if (!Ls.has(lk)) Ls.set(lk, { goals: 0, tg: 0, st: {} }); return Ls.get(lk); };
  const sum = (a, k) => a.reduce((x, y) => x + y[k], 0);
  const mk = (h, name) => { const r = h.slice(-cfg.recentN); return { name, gp: h.length, pf: sum(h, 'gf'), pa: sum(h, 'ga'), recent: { n: r.length, gf: sum(r, 'gf'), ga: sum(r, 'ga') } }; };
  const statKeys = (model.STATS[sport] || []).map(d => d[0]);
  for (const { g: raw, s, lk, feed, target } of stream) {
    const bH = s?.box?.[raw.home], bA = s?.box?.[raw.away], t = new Date(raw.date).getTime();
    // Soccer games that went to extra time: markets settle on the 90 minutes.
    const g = sport === 'soccer' && bH?.per?.length > 2 && bA?.per?.length > 2 ? { ...raw, hs: bH.per[0] + bH.per[1], as: bA.per[0] + bA.per[1] } : raw;
    const hh = hist.get(g.home) || [], ah = hist.get(g.away) || [], hb = boxes.get(g.home) || [], ab = boxes.get(g.away) || [];
    const lH = lk || teamLg.get(g.home), lA = lk || teamLg.get(g.away);
    if (target && lH && lA && hh.length >= cfg.minGames && ah.length >= cfg.minGames) {
      const LH = lgOf(lH), LA = lgOf(lA);
      const side = (prior, box, id) => {
        const prof = profile(sport, prior);
        if (!prof || !box?.players?.length) return null;
        return { missing: missingShare(prof, availFromBox(sport, box), 0), goalieFactor: goalieFactor(prof, startingGoalie(box)), b2b: t - (last.get(id) || 0) < 1.5 * 86400000 ? 1 : 0 };
      };
      const H = side(hb, bH, g.home), A = side(ab, bA, g.away);
      const home = mk(hh, 'Home'), away = mk(ah, 'Away'), avgH = LH.goals / LH.tg, avgA = LA.goals / LA.tg;
      if (cup) { home.avg = avgH; home.k = K[lH] || 1; away.avg = avgA; away.k = K[lA] || 1; }
      const snap = { g, home, away, avg: (avgH + avgA) / 2, odds: s?.odds || null, neutral: !!g.neutral, avail: H && A ? { home: H, away: A } : null, box: bH && bA ? { home: bH, away: bA } : null, counts: {} };
      for (const k of statKeys) {
        const ch = countInputs(hb, k), ca = countInputs(ab, k), sH = LH.st[k], sA = LA.st[k];
        if (ch.n >= 4 && ca.n >= 4 && sH?.n >= 20 && sA?.n >= 20) snap.counts[k] = { home: { ...ch, avg: sH.sum / sH.n }, away: { ...ca, avg: sA.sum / sA.n }, avg: (sH.sum / sH.n + sA.sum / sA.n) / 2 };
      }
      snap.props = { home: playerStats(sport, hb), away: playerStats(sport, ab) };
      out.push(snap);
    }
    if (!feed) continue;
    const LG = lgOf(lk);
    hist.set(g.home, [...hh, { gf: g.hs, ga: g.as }]); hist.set(g.away, [...ah, { gf: g.as, ga: g.hs }]);
    last.set(g.home, t); last.set(g.away, t); teamLg.set(g.home, lk); teamLg.set(g.away, lk);
    if (bH) boxes.set(g.home, [...hb, { ...bH, opp: bA ? { ts: bA.ts, per: bA.per } : null }]);
    if (bA) boxes.set(g.away, [...ab, { ...bA, opp: bH ? { ts: bH.ts, per: bH.per } : null }]);
    for (const k of statKeys) if (bH?.ts?.[k] != null && bA?.ts?.[k] != null) { const x = (LG.st[k] ||= { sum: 0, n: 0 }); x.sum += bH.ts[k] + bA.ts[k]; x.n += 2; }
    LG.goals += g.hs + g.as; LG.tg += 2;
  }
  return out;
}

// Did a market outcome win? true / false, or null for a push or when it can't be settled.
// m = model output for that game, snap = the snapshot (with snap.box = what happened).
function settle(k, m, snap, cfg) {
  const { g, box } = snap, hs = g.hs, as = g.as, mar = hs - as, tot = hs + as;
  const line = lk => Object.values(m.groups).find(x => x.lineKey === lk)?.line;
  const ou = (val, ln, over) => (val == null || ln == null || val === ln ? null : over ? val > ln : val < ln);
  const three = (a, b, side) => (a == null || b == null ? null : side === 'h' ? a > b : side === 'a' ? a < b : a === b);
  const two = (a, b, side) => (a == null || b == null || a === b ? null : side === 'h' ? a > b : a < b);
  const per = (b, n) => (b?.per && b.per.length >= n ? b.per.slice(0, n).reduce((x, y) => x + y, 0) : null);
  const H = box?.home, A = box?.away;
  let x;
  if (k === 'h' || k === 'a') return cfg.draw || mar !== 0 ? (k === 'h' ? mar > 0 : mar < 0) : null;
  if (k === 'd') return mar === 0;
  if (k === 'dc1x') return mar >= 0; if (k === 'dcx2') return mar <= 0; if (k === 'dc12') return mar !== 0;
  if (k === 'dnb_h' || k === 'dnb_a') return mar === 0 ? null : (k === 'dnb_h') === (mar > 0);
  if ((x = /^r_([hda])$/.exec(k))) {
    if (cfg.unit === 'runs') { if (!H?.per || !A?.per) return null; const extra = Math.max(H.per.length, A.per.length) > 9; return x[1] === 'd' ? extra : !extra && (x[1] === 'h' ? mar > 0 : mar < 0); }
    return three(per(H, 3), per(A, 3), x[1]);
  }
  if (k === 'pl_h_m' || k === 'hc_h_m') return mar >= 2; if (k === 'pl_a_p' || k === 'hc_a_p') return mar < 2;
  if (k === 'pl_a_m' || k === 'hc_a_m') return mar <= -2; if (k === 'pl_h_p' || k === 'hc_h_p') return mar > -2;
  if (k === 'ov' || k === 'un') return ou(tot, line('total'), k === 'ov');
  if (k === 'btts_y') return hs > 0 && as > 0; if (k === 'btts_n') return !(hs > 0 && as > 0);
  if (k === 'cs_other') return !m.markets.some(q => q.key === `cs_${hs}_${as}`);
  if ((x = /^cs_(\d+)_(\d+)$/.exec(k))) return +x[1] === hs && +x[2] === as;
  if (k === 'wtn_h') return mar > 0 && as === 0; if (k === 'wtn_a') return mar < 0 && hs === 0;
  if (k === 'odd') return tot % 2 === 1; if (k === 'even') return tot % 2 === 0;
  if ((x = /^tt_([ha])_(ov|un)$/.exec(k))) return ou(x[1] === 'h' ? hs : as, line(`tt_${x[1]}`), x[2] === 'ov');
  const pn = cfg.p1?.n || 1;
  if ((x = /^p1_([hda])$/.exec(k))) return three(per(H, pn), per(A, pn), x[1]);
  if (k === 'p1_ov' || k === 'p1_un') return per(H, pn) == null || per(A, pn) == null ? null : ou(per(H, pn) + per(A, pn), line('p1_total'), k === 'p1_ov');
  const tsv = (b, sk) => b?.ts?.[sk] ?? null;
  if ((x = /^(co|cd|sh|sot|fo|of|tk|sv|ht|bk|pim|reb|ast|tpm|to|stl|blk|yds|pyd|ryd|fd|hit|hr|so|bb)_(ov|un)$/.exec(k))) { const a = tsv(H, x[1]), b = tsv(A, x[1]); return a == null || b == null ? null : ou(a + b, line(x[1]), x[2] === 'ov'); }
  if ((x = /^(co|cd|sh|sot|fo|of|tk|sv|ht|bk|pim|reb|ast|tpm|to|stl|blk|yds|pyd|ryd|fd|hit|hr|so|bb)_([hda])$/.exec(k))) { const a = tsv(H, x[1]), b = tsv(A, x[1]); return m.markets.some(q => q.key === `${x[1]}_d`) ? three(a, b, x[2]) : two(a, b, x[2]); }
  if ((x = /^(co|cd|sh|sot|fo|of|tk|sv|ht|bk|pim|reb|ast|tpm|to|stl|blk|yds|pyd|ryd|fd|hit|hr|so|bb)_([ha])_(ov|un)$/.exec(k))) return ou(tsv(x[2] === 'h' ? H : A, x[1]), line(`${x[1]}_${x[2]}`), x[3] === 'ov');
  if (k === 'sp_h' || k === 'sp_a') { const v = mar + line('spread'); return v === 0 ? null : (k === 'sp_h') === (v > 0); }
  if ((x = /^asp_([ha])_(-?[\d.]+)$/.exec(k))) { const v = mar + +x[2]; return v === 0 ? null : (x[1] === 'h') === (v > 0); }
  if ((x = /^a(ov|un)_(-?[\d.]+)$/.exec(k))) return ou(tot, +x[2], x[1] === 'ov');
  if ((x = /^(h1|q1)_([ha])$/.exec(k))) { const n = x[1] === 'h1' ? 2 : 1; return two(per(H, n), per(A, n), x[2]); }
  if ((x = /^(h1|q1)sp_([ha])$/.exec(k))) { const n = x[1] === 'h1' ? 2 : 1, a = per(H, n), b = per(A, n); if (a == null || b == null) return null; const v = a - b + line(`${x[1]}_spread`); return v === 0 ? null : (x[2] === 'h') === (v > 0); }
  if ((x = /^(h1|q1)_(ov|un)$/.exec(k))) { const n = x[1] === 'h1' ? 2 : 1, a = per(H, n), b = per(A, n); return a == null || b == null ? null : ou(a + b, line(`${x[1]}_total`), x[2] === 'ov'); }
  if ((x = /^wm_([ha])_(\d+)$/.exec(k))) { const band = cfg.bands.find(b => b[0] === +x[2]), mm = x[1] === 'h' ? mar : -mar; return mm >= band[0] && (band[1] == null || mm <= band[1]); }
  return null;
}

module.exports = { get, pool, collect, scoreOf, amToDec, num, loadGames, loadCupGames, summaryData, extractOdds, extractBox, profile, missingShare, goalieFactor, availFromBox, startingGoalie, countInputs, playerStats, propActual, statVal, strengths, snapshots, settle, WINDOW };
