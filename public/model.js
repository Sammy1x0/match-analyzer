// Probability models. Two families:
//  - "poisson": low-scoring sports (soccer, hockey). Each side's goals follow a Poisson
//    distribution whose mean comes from attack/defence strength relative to the league.
//  - "normal": high-scoring sports (basketball, American football). The final margin and
//    total are treated as normally distributed around the expected values.
//  - "elo": tennis. Each player has a rating that moves with every result; the rating gap gives
//    the chance of winning, and a point-by-point model turns that into sets and games.
// On top of the team ratings sit: player availability (injuries / line-ups), count markets
// (corners, bookings), period markets (halves, quarters) and player props.

(function () {
const IS_NODE = typeof module !== 'undefined' && !!module.exports;

// Base settings were tuned on last season's games with tune.js. Settings marked "measured"
// are overwritten from params.json, which tune-extras.js produces from last season's data.
// prior = how many league-average games each team's rating is diluted with (higher = more cautious).
const SPORTS = {
  soccer: {
    type: 'poisson', homeF: 1.12, awayF: 0.90, prior: 8, minGames: 6, recentWeight: 0.15, recentN: 6, rho: -0.06, draw: true, defaultTotal: 2.5, unit: 'goals',
    injuryK: 0, // measured: effect of missing regulars on expected goals
    p1: { label: '1st half', share: 0.44 }, // measured: share of goals scored in the first half
  },
  hockey: {
    type: 'poisson', homeF: 1.04, awayF: 0.97, prior: 48, minGames: 8, recentWeight: 0.15, recentN: 10, rho: 0, draw: false, defaultTotal: 5.5, unit: 'goals',
    injuryK: 0, goalieK: 0, restK: 0, // measured
    p1: { label: '1st period', share: 0.31 }, // measured
  },
  baseball: {
    // Runs vary more than a plain count model allows (disp), and games level after nine innings go to extras.
    type: 'poisson', homeF: 1.02, awayF: 0.98, prior: 60, minGames: 15, recentWeight: 0.1, recentN: 15, rho: 0, draw: false, defaultTotal: 8.5, unit: 'runs',
    disp: 2, maxScore: 26, noOddEven: true, otBig: 0.3, // otBig: share of extra-inning wins that are by two or more
    labels: { ml: 'Moneyline (incl. extra innings)', reg: 'Result after 9 innings', regSuffix: 'after 9 innings', level: 'Level after 9 innings', line: 'Run line', starter: 'Starting pitcher' },
    injuryK: 0, goalieK: 0.5, // measured: effect of the starting pitcher
    p1: { label: '1st 5 innings', share: 0.56, n: 5 }, // measured
  },
  tennis: {
    type: 'elo', unit: 'sets', minGames: 8, recentN: 10,
    kBase: 250, scale: 1,           // measured: how fast ratings move, and how far to trust the gap
    serve: { atp: 0.64, wta: 0.57 }, // measured: average share of points won on serve
    form: 0.03,                      // measured: how much a player's level swings from one day to the next
  },
  basketball: {
    type: 'normal', hca: 1.5, sdWin: 12.5, sdMargin: 14.5, sdTotal: 19, prior: 6, minGames: 6, recentWeight: 0.3, recentN: 10, unit: 'points',
    injuryPts: 0, // measured: points of margin per 100% of usual output missing
    restPts: 0,   // measured: points of margin lost when playing on back-to-back days
    sdTeam: 12, bands: [[1, 5], [6, 10], [11, null]],
    h1: { marginShare: 0.5, totalShare: 0.5, sdMargin: 9.5, sdTotal: 13 },   // measured
    q1: { marginShare: 0.25, totalShare: 0.25, sdMargin: 6.5, sdTotal: 8.5 }, // measured
    propDisp: 1, // measured: extra spread on player stat lines
  },
  football: {
    type: 'normal', hca: 1.8, sdWin: 13.3, sdMargin: 13.3, sdTotal: 13.5, prior: 3, minGames: 3, recentWeight: 0.3, recentN: 4, unit: 'points',
    injuryPts: 0, // measured: points of margin when the usual quarterback is out
    sdTeam: 9.5, bands: [[1, 6], [7, 13], [14, null]],
    h1: { marginShare: 0.5, totalShare: 0.49, sdMargin: 9.5, sdTotal: 9.5 }, // measured
    q1: { marginShare: 0.22, totalShare: 0.2, sdMargin: 6, sdTotal: 6 },     // measured
  },
};
// Team stat markets per sport: [key, name in market titles, category in the app].
// Each gets a total, a "most" and a per-team line. Settings per stat are measured (params.json).
const STATS = {
  tennis: [],
  soccer: [['co', 'corners', 'Corners'], ['cd', 'bookings', 'Bookings'], ['sh', 'shots', 'Shots'], ['sot', 'shots on target', 'Shots'],
    ['fo', 'fouls', 'Fouls, offsides, tackles, saves'], ['of', 'offsides', 'Fouls, offsides, tackles, saves'], ['tk', 'tackles', 'Fouls, offsides, tackles, saves'], ['sv', 'goalkeeper saves', 'Fouls, offsides, tackles, saves']],
  baseball: [['hit', 'hits', 'Team stats'], ['hr', 'home runs', 'Team stats'], ['so', 'batter strikeouts', 'Team stats'], ['bb', 'walks', 'Team stats']],
  hockey: [['sh', 'shots on goal', 'Team stats'], ['ht', 'hits', 'Team stats'], ['bk', 'blocked shots', 'Team stats'], ['pim', 'penalty minutes', 'Team stats']],
  basketball: [['reb', 'rebounds', 'Team stats'], ['ast', 'assists', 'Team stats'], ['tpm', '3-pointers made', 'Team stats'], ['to', 'turnovers', 'Team stats'], ['stl', 'steals', 'Team stats'], ['blk', 'blocks', 'Team stats']],
  football: [['yds', 'total yards', 'Team stats'], ['pyd', 'passing yards', 'Team stats'], ['ryd', 'rushing yards', 'Team stats'], ['fd', 'first downs', 'Team stats'], ['to', 'turnovers', 'Team stats']],
};
const STAT_DEFAULT = { prior: 12, homeF: 1, awayF: 1, disp: 1.2 };
// Player props per sport: [key, label, scales with the team's expected scoring, smallest average worth listing].
const PROPS = {
  tennis: [],
  basketball: [['pts', 'Points', 1, 2], ['reb', 'Rebounds', 0, 1], ['ast', 'Assists', 1, 1], ['tpm', '3-pointers made', 1, 0.4], ['stl', 'Steals', 0, 0.4], ['blk', 'Blocks', 0, 0.4], ['to', 'Turnovers', 0, 0.6], ['pra', 'Points + rebounds + assists', 1, 4]],
  soccer: [['sh', 'Shots', 1, 0.5], ['sot', 'Shots on target', 1, 0.25], ['g', 'Goals (over 0.5 = to score)', 1, 0.12], ['a', 'Assists', 1, 0.1], ['fc', 'Fouls committed', 0, 0.5], ['cd', 'Cards (over 0.5 = to be booked)', 0, 0.12], ['sv', 'Saves', 0, 1]],
  hockey: [['sog', 'Shots on goal', 1, 0.8], ['pts', 'Points', 1, 0.3], ['g', 'Goals (over 0.5 = to score)', 1, 0.15], ['a', 'Assists', 1, 0.2], ['sv', 'Saves', 0, 10]],
  baseball: [['hit', 'Hits', 1, 0.4], ['hr', 'Home runs (over 0.5 = to homer)', 1, 0.08], ['rbi', 'Runs batted in', 1, 0.25], ['run', 'Runs scored', 1, 0.25], ['pk', 'Pitcher strikeouts', 0, 2], ['pha', 'Pitcher hits allowed', 0, 2], ['per', 'Pitcher earned runs', 0, 1]],
  football: [['pyd', 'Passing yards', 1, 80], ['ptd', 'Passing touchdowns', 1, 0.5], ['cmp', 'Completions', 0, 8], ['ryd', 'Rushing yards', 1, 15], ['rec', 'Receptions', 0, 1.5], ['recyd', 'Receiving yards', 1, 15], ['td', 'Touchdowns (rushing + receiving)', 1, 0.2]],
};

function applyParams(measured) {
  for (const s of Object.keys(measured || {})) if (SPORTS[s]) for (const [k, v] of Object.entries(measured[s])) SPORTS[s][k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...SPORTS[s][k], ...v } : v;
}
if (IS_NODE) {
  try { applyParams(require('./params.json')); } catch { /* params.json not generated yet: defaults above apply */ }
  try { applyParams({ tennis: require('./tennis-params.json') }); } catch { /* same for tennis */ }
}

// ---------- Player availability helpers (shared by the site and the backtest) ----------
// Share of a team's usual output that is unavailable. avail: id -> 0..1 (1 = fully available).
function missingShare(prof, avail, dflt = 1) {
  if (!prof) return 0;
  let m = 0;
  for (const p of prof.players) { const a = avail?.[p.id]; m += p.importance * (1 - Math.max(0, Math.min(1, a ?? dflt))); }
  return m;
}
// Opponent's expected goals multiply by this when goalieId starts instead of the team's usual mix.
function goalieFactor(prof, goalieId) {
  const g = prof?.goalies?.find(x => x.id === goalieId);
  if (!g) return 1;
  if (g.f) return Math.max(0.7, Math.min(1.4, g.f)); // baseball: the pitcher's runs allowed against the staff's
  return Math.max(0.8, Math.min(1.25, (1 - g.sv) / (1 - prof.teamSv)));
}
// Injury-report wording -> how available the player is.
function statusAvail(status) {
  const s = String(status || '').toLowerCase();
  if (/out|injured reserve|suspen|doubtful|\bir\b/.test(s)) return 0;
  if (/questionable|day-to-day|game-time/.test(s)) return 0.5;
  if (/probable/.test(s)) return 0.85;
  return 1;
}

function normCdf(x) {
  // Abramowitz-Stegun approximation of the standard normal CDF.
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function poissonPmf(lambda, k) {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

// Distribution of a count (corners, cards, a player's points) with the given mean and
// dispersion (variance / mean). 1 = Poisson; above 1 = wider (negative binomial).
function countDist(mean, disp, max) {
  const out = new Array(max + 1).fill(0);
  if (mean <= 0) { out[0] = 1; return out; }
  if (disp <= 1.001) { for (let k = 0; k <= max; k++) out[k] = poissonPmf(mean, k); }
  else {
    const r = mean / (disp - 1), q = 1 - 1 / disp;
    out[0] = Math.pow(1 / disp, r);
    for (let k = 1; k <= max; k++) out[k] = out[k - 1] * (k - 1 + r) / k * q;
  }
  const s = out.reduce((a, b) => a + b, 0);
  return out.map(v => v / s);
}
// P(over) and P(under) for a line, ignoring the push when the line is a whole number.
function overUnder(dist, line) {
  let over = 0, push = 0;
  dist.forEach((p, k) => { if (k > line) over += p; else if (k === line) push += p; });
  const np = 1 - push;
  return { over: over / np, under: (1 - over - push) / np };
}

// Per-game rate pulled toward the league average, so a few freak results don't dominate.
function shrunk(total, games, leagueAvg, prior) {
  return (total + prior * leagueAvg) / (games + prior);
}

// Blend season-long rate with recent-form rate.
function blended(team, key, leagueAvg, cfg) {
  const season = shrunk(team[key], team.gp, leagueAvg, cfg.prior);
  const r = team.recent;
  if (!r || r.n < Math.ceil(cfg.recentN / 2)) return season;
  const recent = shrunk(key === 'pf' ? r.gf : r.ga, r.n, leagueAvg, cfg.prior);
  return (1 - cfg.recentWeight) * season + cfg.recentWeight * recent;
}

// The availability effect is weaker early in a season (thin ratings, unsettled rotations),
// so it phases in until teams have played cfg.injuryRamp games.
const ramp = (cfg, home, away) => (cfg.injuryRamp ? Math.min(1, (home.gp + away.gp) / 2 / cfg.injuryRamp) : 1);

const fair = p => (p > 0 ? 1 / p : null);
const halfLine = x => Math.round(x - 0.5) + 0.5; // nearest .5 line
const sgn = x => (x > 0 ? `+${x}` : `${x}`);
const lineOf = (opts, key, dflt) => { const v = opts.lines?.[key] ?? opts[key]; return Number.isFinite(v) ? v : dflt; };

// Collects markets. group(name, {lineKey, line, pick}) declares a group; pick:false marks
// ladders where naming a single "model pick" makes no sense.
function book() {
  const markets = [], groups = {};
  return {
    markets, groups,
    group(name, meta = {}) { groups[name] = { pick: true, ...meta }; return (key, label, prob) => markets.push({ group: name, key, label, prob, fair: fair(prob) }); },
  };
}

// Team stat markets (corners, bookings, shots, rebounds, yards…): each side's count comes from
// its own rate and what the opponent usually allows, both relative to the league average.
// In cups the two sides can come from different leagues, so each carries its own average.
function countMarkets(b, [prefix, name, cat], c, cc, opts, home, away) {
  if (!c || !c.home || !c.away || c.home.n < 3 || c.away.n < 3 || !(c.avg > 0)) return null;
  cc = { ...STAT_DEFAULT, ...cc };
  const hf = opts.neutral ? 1 : cc.homeF, af = opts.neutral ? 1 : cc.awayF;
  const rate = (t, k) => { const avg = t.avg || c.avg; return shrunk(t[k], t.n, avg, cc.prior) / avg; };
  const lh = c.avg * rate(c.home, 'f') * rate(c.away, 'a') * hf;
  const la = c.avg * rate(c.away, 'f') * rate(c.home, 'a') * af;
  const big = lh + la > 80; // yards and the like: a bell curve instead of counting every value
  let tot, dh, da, pH, pD = 0, pA;
  const sd = m => Math.sqrt(Math.max(m, 1) * cc.disp);
  if (big) { pH = normCdf((lh - la) / Math.sqrt(sd(lh) ** 2 + sd(la) ** 2)); pA = 1 - pH; }
  else {
    const MAX = Math.min(120, Math.ceil(Math.max(lh, la) * 2.5 + 12));
    dh = countDist(lh, cc.disp, MAX); da = countDist(la, cc.disp, MAX); tot = new Array(2 * MAX + 1).fill(0); pH = 0; pA = 0;
    for (let i = 0; i <= MAX; i++) for (let j = 0; j <= MAX; j++) { const p = dh[i] * da[j]; tot[i + j] += p; if (i > j) pH += p; else if (i === j) pD += p; else pA += p; }
  }
  const ou = (dist, mean, sdv, line) => (big ? (() => { const o = 1 - normCdf((line - mean) / sdv); return { over: o, under: 1 - o }; })() : overUnder(dist, line));
  const line = lineOf(opts, prefix, halfLine(lh + la));
  let g = b.group(/^total /i.test(name) ? `${name[0].toUpperCase()}${name.slice(1)} (both teams)` : `Total ${name}`, { lineKey: prefix, line, cat });
  const t = ou(tot, lh + la, Math.sqrt(sd(lh) ** 2 + sd(la) ** 2), line);
  g(`${prefix}_ov`, `Over ${line}`, t.over); g(`${prefix}_un`, `Under ${line}`, t.under);
  g = b.group(`Most ${name}`, { cat });
  g(`${prefix}_h`, home.name, pH); if (!big) g(`${prefix}_d`, 'Level', pD); g(`${prefix}_a`, away.name, pA);
  for (const [side, team, dist, lam] of [['h', home, dh, lh], ['a', away, da, la]]) {
    const lk = `${prefix}_${side}`, ln = lineOf(opts, lk, halfLine(lam));
    g = b.group(`${team.name} ${name}`, { lineKey: lk, line: ln, cat });
    const r = ou(dist, lam, sd(lam), ln);
    g(`${lk}_ov`, `Over ${ln}`, r.over); g(`${lk}_un`, `Under ${ln}`, r.under);
  }
  return { home: lh, away: la, total: lh + la };
}
function statMarkets(b, sport, cfg, opts, home, away) {
  const out = {};
  for (const def of STATS[sport] || []) { const r = countMarkets(b, def, opts.counts?.[def[0]], cfg.stats?.[def[0]], opts, home, away); if (r) out[def[0]] = r; }
  return out;
}

// Player props: each player's recent per-game average, scaled by how the team is expected to
// score, with a spread measured from his own games. eh / ea = the teams' expected scores.
function propMarkets(sport, cfg, opts, home, away, eh, ea) {
  if (!opts.props) return undefined;
  const props = [];
  for (const [side, team, exp] of [['home', home, eh], ['away', away, ea]]) {
    const usual = team.gp ? team.pf / team.gp : 0;
    const scale = usual > 0 ? Math.max(0.9, Math.min(1.1, exp / usual)) : 1;
    for (const pl of opts.props[side] || []) for (const [sk, label, scales, minMean] of PROPS[sport] || []) {
      const st = pl.stats?.[sk]; if (!st || st.mean < minMean) continue;
      const mean = st.mean * (scales ? scale : 1) * (cfg.propMean?.[sk] ?? 1);
      const mult = (typeof cfg.propDisp === 'object' ? cfg.propDisp?.[sk] : cfg.propDisp) || 1;
      const key = `p_${pl.id}_${sk}`, line = lineOf(opts, key, halfLine(mean));
      let r;
      if (mean > 40) { const sdv = Math.sqrt(Math.max(st.vr, mean) * mult), o = 1 - normCdf((line - mean) / sdv); r = { over: o, under: 1 - o }; }
      else r = overUnder(countDist(mean, Math.max(1, st.vr / Math.max(st.mean, 0.01)) * mult, Math.ceil(mean * 4 + 25)), line);
      props.push({ key, side, playerId: pl.id, player: pl.name, pos: pl.pos, stat: label, sk, games: st.n, mean, line, pOver: r.over, pUnder: r.under });
    }
  }
  return props;
}

function poissonModel(cfg, home, away, leagueAvg, opts) {
  const hf = opts.neutral ? 1 : cfg.homeF, af = opts.neutral ? 1 : cfg.awayF;
  // In cups each side is rated against its own league (avg) and moved by that league's strength (k).
  const avH = home.avg || leagueAvg, avA = away.avg || leagueAvg, kH = home.k || 1, kA = away.k || 1;
  const attH = blended(home, 'pf', avH, cfg) / avH * kH;
  const defH = blended(home, 'pa', avH, cfg) / avH / kH;
  const attA = blended(away, 'pf', avA, cfg) / avA * kA;
  const defA = blended(away, 'pa', avA, cfg) / avA / kA;
  let lh = leagueAvg * attH * defA * hf;
  let la = leagueAvg * attA * defH * af;
  const base = { home: lh, away: la };

  // Player availability: the side missing more of its usual output scores less and concedes more.
  const av = opts.avail;
  if (av) {
    const f = Math.exp((cfg.injuryK || 0) * ramp(cfg, home, away) * (av.away.missing - av.home.missing) + (cfg.restK || 0) * ((av.away.b2b || 0) - (av.home.b2b || 0)));
    lh *= f; la /= f;
    if (cfg.goalieK) { lh *= Math.pow(av.away.goalieFactor || 1, cfg.goalieK); la *= Math.pow(av.home.goalieFactor || 1, cfg.goalieK); }
  }

  const MAX = cfg.maxScore || 12, wide = cfg.disp > 1;
  const dh = wide ? countDist(lh, cfg.disp, MAX) : null, da = wide ? countDist(la, cfg.disp, MAX) : null;
  const grid = [];
  let sum = 0;
  for (let i = 0; i <= MAX; i++) {
    grid.push([]);
    for (let j = 0; j <= MAX; j++) {
      let p = wide ? dh[i] * da[j] : poissonPmf(lh, i) * poissonPmf(la, j);
      // Dixon-Coles adjustment: plain Poisson under-counts low-scoring draws.
      if (cfg.rho) {
        if (i === 0 && j === 0) p *= 1 - lh * la * cfg.rho;
        else if (i === 0 && j === 1) p *= 1 + lh * cfg.rho;
        else if (i === 1 && j === 0) p *= 1 + la * cfg.rho;
        else if (i === 1 && j === 1) p *= 1 - cfg.rho;
      }
      grid[i].push(p);
      sum += p;
    }
  }
  let pH = 0, pD = 0, pA = 0, btts = 0, h2 = 0, a2 = 0, odd = 0, hNil = 0, aNil = 0;
  const totalLine = lineOf(opts, 'total', cfg.defaultTotal);
  let over = 0, push = 0;
  const scores = [];
  for (let i = 0; i <= MAX; i++) for (let j = 0; j <= MAX; j++) {
    const p = (grid[i][j] /= sum);
    if (i > j) pH += p; else if (i === j) pD += p; else pA += p;
    if (i - j >= 2) h2 += p; if (j - i >= 2) a2 += p;
    if (i > 0 && j > 0) btts += p;
    if ((i + j) % 2) odd += p;
    if (i > j && j === 0) hNil += p; if (j > i && i === 0) aNil += p;
    if (i + j > totalLine) over += p; else if (i + j === totalLine) push += p;
    scores.push({ h: i, a: j, p });
  }
  scores.sort((x, y) => y.p - x.p);
  const under = 1 - over - push;
  const noPush = 1 - push;

  const b = book();
  let g, mlH = pH, mlA = pA;
  if (cfg.draw) {
    g = b.group('Match result');
    g('h', `${home.name} win`, pH); g('d', 'Draw', pD); g('a', `${away.name} win`, pA);
    g = b.group('Double chance', { pick: false });
    g('dc1x', `${home.name} or draw`, pH + pD); g('dcx2', `${away.name} or draw`, pA + pD); g('dc12', 'Either team wins', pH + pA);
    g = b.group('Draw no bet');
    g('dnb_h', home.name, pH / (pH + pA)); g('dnb_a', away.name, pA / (pH + pA));
  } else {
    // Hockey: games level after regulation go to overtime; split that mass by relative strength.
    mlH = pH + pD * (pH / (pH + pA)); mlA = 1 - mlH;
    const lb = cfg.labels || {};
    g = b.group(lb.ml || 'Moneyline (incl. overtime)');
    g('h', `${home.name} win`, mlH); g('a', `${away.name} win`, mlA);
    g = b.group(lb.reg || 'Regulation time result');
    g('r_h', `${home.name} ${lb.regSuffix || 'in regulation'}`, pH); g('r_d', lb.level || 'Level after regulation', pD); g('r_a', `${away.name} ${lb.regSuffix || 'in regulation'}`, pA);
    // Hockey overtime wins are always by one goal, so -1.5 needs a two-goal regulation win.
    // Baseball extra-inning wins are sometimes by more (otBig).
    if (cfg.otBig) { h2 += pD * (pH / (pH + pA)) * cfg.otBig * 0.5; a2 += pD * (pA / (pH + pA)) * cfg.otBig * 1.5; }
    g = b.group(lb.line || 'Puck line', { pick: false });
    g('pl_h_m', `${home.name} -1.5`, h2); g('pl_a_p', `${away.name} +1.5`, 1 - h2);
    g('pl_a_m', `${away.name} -1.5`, a2); g('pl_h_p', `${home.name} +1.5`, 1 - a2);
  }
  g = b.group(`Total ${cfg.unit}`, { lineKey: 'total', line: totalLine });
  g('ov', `Over ${totalLine}`, over / noPush); g('un', `Under ${totalLine}`, under / noPush);
  if (cfg.draw) {
    g = b.group('Both teams to score');
    g('btts_y', 'Yes', btts); g('btts_n', 'No', 1 - btts);
    g = b.group('Handicap', { pick: false });
    g('hc_h_m', `${home.name} -1.5`, h2); g('hc_a_p', `${away.name} +1.5`, 1 - h2);
    g('hc_a_m', `${away.name} -1.5`, a2); g('hc_h_p', `${home.name} +1.5`, 1 - a2);
    g = b.group('Win to nil', { pick: false });
    g('wtn_h', home.name, hNil); g('wtn_a', away.name, aNil);
    g = b.group('Correct score');
    const top = scores.slice(0, 12);
    top.forEach(s => g(`cs_${s.h}_${s.a}`, `${s.h}-${s.a}`, s.p));
    g('cs_other', 'Any other score', 1 - top.reduce((s, x) => s + x.p, 0));
  }

  if (!cfg.noOddEven) {
    if (!cfg.draw) odd += pD; // a game level after regulation ends with one more goal
    g = b.group('Total goals odd / even');
    g('odd', 'Odd', odd); g('even', 'Even', 1 - odd);
  }
  // Each team's own goals
  for (const [side, team, lam] of [['h', home, lh], ['a', away, la]]) {
    const lk = `tt_${side}`, L = lineOf(opts, lk, halfLine(lam)), r = overUnder(countDist(lam, cfg.disp || 1, MAX + 3), L);
    g = b.group(`${team.name} ${cfg.unit}`, { lineKey: lk, line: L });
    g(`${lk}_ov`, `Over ${L}`, r.over); g(`${lk}_un`, `Under ${L}`, r.under);
  }
  // First half / first period: the same model on that period's share of the goals.
  const periods = {};
  if (cfg.p1) {
    const s = cfg.p1.share, PM = wide ? 18 : 8, ph = countDist(lh * s, cfg.disp || 1, PM), pa = countDist(la * s, cfg.disp || 1, PM), tot = new Array(2 * PM + 1).fill(0);
    let w = 0, d = 0, l = 0;
    for (let i = 0; i <= PM; i++) for (let j = 0; j <= PM; j++) { const p = ph[i] * pa[j]; tot[i + j] += p; if (i > j) w += p; else if (i === j) d += p; else l += p; }
    periods.p1 = { home: lh * s, away: la * s };
    g = b.group(`${cfg.p1.label} result`);
    g('p1_h', home.name, w); g('p1_d', 'Level', d); g('p1_a', away.name, l);
    const L = lineOf(opts, 'p1_total', halfLine((lh + la) * s)), r = overUnder(tot, L);
    g = b.group(`${cfg.p1.label} ${cfg.unit}`, { lineKey: 'p1_total', line: L });
    g('p1_ov', `Over ${L}`, r.over); g('p1_un', `Under ${L}`, r.under);
  }

  const out = {
    periods,
    pHome: mlH, pDraw: cfg.draw ? pD : null, pAway: mlA, expHome: lh, expAway: la, expTotal: lh + la, totalLine,
    base, ratings: { home: { attack: attH, defence: defH }, away: { attack: attA, defence: defA } },
    topScores: scores.slice(0, 6),
  };
  out.stats = statMarkets(b, cfg.sport, cfg, opts, home, away);
  out.props = propMarkets(cfg.sport, cfg, opts, home, away, lh, la);
  return { ...out, markets: b.markets, groups: b.groups };
}

function normalModel(cfg, home, away, leagueAvg, opts) {
  const hca = opts.neutral ? 0 : cfg.hca;
  const offH = blended(home, 'pf', leagueAvg, cfg), defH = blended(home, 'pa', leagueAvg, cfg);
  const offA = blended(away, 'pf', leagueAvg, cfg), defA = blended(away, 'pa', leagueAvg, cfg);
  let eh = leagueAvg + (offH - leagueAvg) + (defA - leagueAvg) + hca / 2;
  let ea = leagueAvg + (offA - leagueAvg) + (defH - leagueAvg) - hca / 2;
  const base = { home: eh, away: ea };
  const av = opts.avail;
  if (av) { const shift = (cfg.injuryPts || 0) * ramp(cfg, home, away) * (av.away.missing - av.home.missing) + (cfg.restPts || 0) * ((av.away.b2b || 0) - (av.home.b2b || 0)); eh += shift / 2; ea -= shift / 2; }
  const margin = eh - ea, total = eh + ea;

  const spreadLine = lineOf(opts, 'spread', halfLine(-margin));
  const totalLine = lineOf(opts, 'total', halfLine(total));
  const pH = normCdf(margin / (cfg.sdWin || cfg.sdMargin)); // sdWin is tuned for win probability
  const cover = (m, line, sd) => normCdf((m + line) / sd);  // sdMargin etc. are the real spread of results
  const overP = (exp, line, sd) => 1 - normCdf((line - exp) / sd);

  const b = book();
  let g = b.group('Moneyline');
  g('h', `${home.name} win`, pH); g('a', `${away.name} win`, 1 - pH);
  g = b.group('Point spread', { lineKey: 'spread', line: spreadLine });
  let p = cover(margin, spreadLine, cfg.sdMargin);
  g('sp_h', `${home.name} ${sgn(spreadLine)}`, p); g('sp_a', `${away.name} ${sgn(-spreadLine)}`, 1 - p);
  g = b.group('Alternative spreads', { pick: false });
  for (const d of [-6, -3, 3, 6]) { const L = spreadLine + d; p = cover(margin, L, cfg.sdMargin); g(`asp_h_${L}`, `${home.name} ${sgn(L)}`, p); g(`asp_a_${L}`, `${away.name} ${sgn(-L)}`, 1 - p); }
  g = b.group(`Total ${cfg.unit}`, { lineKey: 'total', line: totalLine });
  p = overP(total, totalLine, cfg.sdTotal);
  g('ov', `Over ${totalLine}`, p); g('un', `Under ${totalLine}`, 1 - p);
  g = b.group('Alternative totals', { pick: false });
  const step = cfg.sdTotal > 16 ? 5 : 3;
  for (const d of [-2 * step, -step, step, 2 * step]) { const L = totalLine + d; p = overP(total, L, cfg.sdTotal); g(`aov_${L}`, `Over ${L}`, p); g(`aun_${L}`, `Under ${L}`, 1 - p); }
  for (const [side, team, exp] of [['h', home, eh], ['a', away, ea]]) {
    const lk = `tt_${side}`, L = lineOf(opts, lk, halfLine(exp));
    g = b.group(`${team.name} total ${cfg.unit}`, { lineKey: lk, line: L });
    p = overP(exp, L, cfg.sdTeam);
    g(`${lk}_ov`, `Over ${L}`, p); g(`${lk}_un`, `Under ${L}`, 1 - p);
  }
  // Halves and quarters: a share of the full-game expectation, with their own (measured) spread.
  const periods = {};
  for (const [pk, label] of [['h1', '1st half'], ['q1', '1st quarter']]) {
    const c = cfg[pk]; if (!c) continue;
    const m = margin * c.marginShare, t = total * c.totalShare;
    periods[pk] = { margin: m, total: t };
    const pw = normCdf(m / c.sdMargin);
    g = b.group(`${label} winner (tie = no bet)`);
    g(`${pk}_h`, home.name, pw); g(`${pk}_a`, away.name, 1 - pw);
    const sl = lineOf(opts, `${pk}_spread`, halfLine(-m));
    g = b.group(`${label} spread`, { lineKey: `${pk}_spread`, line: sl });
    p = cover(m, sl, c.sdMargin);
    g(`${pk}sp_h`, `${home.name} ${sgn(sl)}`, p); g(`${pk}sp_a`, `${away.name} ${sgn(-sl)}`, 1 - p);
    const tl = lineOf(opts, `${pk}_total`, halfLine(t));
    g = b.group(`${label} total`, { lineKey: `${pk}_total`, line: tl });
    p = overP(t, tl, c.sdTotal);
    g(`${pk}_ov`, `Over ${tl}`, p); g(`${pk}_un`, `Under ${tl}`, 1 - p);
  }
  // Winning margin bands, scaled so each side's bands add up to its win probability.
  if (cfg.bands) {
    g = b.group('Winning margin');
    for (const [side, team, mm, pw] of [['h', home, margin, pH], ['a', away, -margin, 1 - pH]]) {
      const raw = cfg.bands.map(([lo, hi]) => normCdf(((hi ?? 1e9) + 0.5 - mm) / cfg.sdMargin) - normCdf((lo - 0.5 - mm) / cfg.sdMargin));
      const s = raw.reduce((x, y) => x + y, 0);
      cfg.bands.forEach(([lo, hi], i) => g(`wm_${side}_${lo}`, `${team.name} by ${hi ? `${lo}-${hi}` : `${lo}+`}`, pw * raw[i] / s));
    }
  }

  const stats = statMarkets(b, cfg.sport, cfg, opts, home, away);
  const props = propMarkets(cfg.sport, cfg, opts, home, away, eh, ea);
  return {
    pHome: pH, pDraw: null, pAway: 1 - pH, expHome: eh, expAway: ea, expTotal: total, expMargin: margin,
    spreadLine, totalLine, base, periods,
    ratings: { home: { offence: offH, defence: defH, net: offH - defH }, away: { offence: offA, defence: defA, net: offA - defA } },
    markets: b.markets, groups: b.groups, props, stats,
  };
}

// ---------- Tennis ----------
// Chance the server wins a game when he wins each point with probability p.
function holdProb(p) { const q = 1 - p; return p ** 4 * (1 + 4 * q + 10 * q * q) + 20 * p ** 3 * q ** 3 * (p * p / (1 - 2 * p * q)); }
// One set between A and B: sA, sB = share of service points each wins. Returns the chance of
// every final game score, e.g. {'6-4': 0.11, '4-6': 0.07, ...}, averaged over who serves first.
function setScores(sA, sB) {
  const hA = holdProb(sA), hB = holdProb(sB), out = {};
  // Tie-break: first to 7 by two, taken as a run of points at A's average point-winning rate.
  const pt = (sA + 1 - sB) / 2, tb = (() => { const P = Array.from({ length: 8 }, () => new Array(8).fill(0)); P[0][0] = 1; let win = 0;
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) { if (i === 6 && j === 6) continue; const v = P[i][j]; if (!v) continue; if (i + 1 === 7) win += v * pt; else P[i + 1][j] += v * pt; if (j + 1 < 7) P[i][j + 1] += v * (1 - pt); }
    return win + P[6][6] * (pt * pt / (pt * pt + (1 - pt) * (1 - pt))); })();
  for (const first of [0, 1]) {
    const P = Array.from({ length: 8 }, () => new Array(8).fill(0)); P[0][0] = 0.5;
    for (let n = 0; n <= 13; n++) for (let i = Math.max(0, n - 7); i <= Math.min(7, n); i++) {
      const j = n - i, v = P[i][j]; if (!v || j > 7) continue;
      const done = (i >= 6 || j >= 6) && Math.abs(i - j) >= 2 || i === 7 || j === 7;
      if (done) { out[`${i}-${j}`] = (out[`${i}-${j}`] || 0) + v; continue; }
      if (i === 6 && j === 6) { P[7][6] += v * tb; P[6][7] += v * (1 - tb); continue; }
      const aServes = (n + first) % 2 === 0, w = aServes ? hA : 1 - hB;
      P[i + 1][j] += v * w; P[i][j + 1] += v * (1 - w);
    }
  }
  return out;
}
// Whole match from the set model: chance of each set score, and the spread of total games and
// of the games margin (A minus B). need = sets needed to win (2 or 3).
function matchFromSets(sc, need) {
  const OFF = 40, zero = () => ({ tot: new Array(70).fill(0), mar: new Array(2 * OFF + 1).fill(0), p: 0 });
  const outcomes = Object.entries(sc).map(([k, p]) => { const [i, j] = k.split('-').map(Number); return { i, j, p }; });
  let states = new Map([['0-0', (() => { const z = zero(); z.tot[0] = 1; z.mar[OFF] = 1; z.p = 1; return z; })()]]);
  const fin = {}, tot = new Array(70).fill(0), mar = new Array(2 * OFF + 1).fill(0);
  for (let round = 0; round < 2 * need - 1; round++) {
    const next = new Map();
    for (const [key, st] of states) {
      const [a, b] = key.split('-').map(Number);
      for (const o of outcomes) {
        const na = a + (o.i > o.j ? 1 : 0), nb = b + (o.j > o.i ? 1 : 0), nk = `${na}-${nb}`, g = o.i + o.j, d = o.i - o.j;
        const end = na === need || nb === need;
        let t = end ? null : next.get(nk); if (!end && !t) { t = zero(); next.set(nk, t); }
        if (end) fin[nk] = (fin[nk] || 0) + st.p * o.p; else t.p += st.p * o.p;
        const T = end ? tot : t.tot, M = end ? mar : t.mar;
        for (let x = 0; x + g < 70; x++) if (st.tot[x]) T[x + g] += st.tot[x] * o.p;
        for (let x = 0; x <= 2 * OFF; x++) if (st.mar[x] && x + d >= 0 && x + d <= 2 * OFF) M[x + d] += st.mar[x] * o.p;
      }
    }
    states = next;
  }
  return { fin, tot, mar, OFF };
}
function tennisModel(cfg, A, B, opts) {
  const need = opts.bestOf === 5 ? 3 : 2, base = cfg.serve?.[opts.tour] || 0.62;
  const elo = 1 / (1 + Math.pow(10, -(cfg.scale || 1) * (A.elo - B.elo) / 400)); // chance of winning a best-of-three
  const setP = sc => Object.entries(sc).reduce((t, [k, p]) => { const [i, j] = k.split('-').map(Number); return t + (i > j ? p : 0); }, 0);
  const bo3 = ps => ps * ps * (3 - 2 * ps);
  // A player's level differs from day to day, which makes straight-set results more common than
  // independent sets would: so mix three "days" (the favourite below, at, and above his usual level).
  const DAYS = [[-1, 0.25], [0, 0.5], [1, 0.25]], f = cfg.form || 0;
  const days = d => DAYS.map(([e, w]) => ({ w, sc: setScores(Math.min(0.95, Math.max(0.05, base + d + e * f)), Math.min(0.95, Math.max(0.05, base - d - e * f))) }));
  // Find the serve-point gap that reproduces the rating-based chance.
  let lo = -0.25, hi = 0.25, mix;
  for (let it = 0; it < 26; it++) { const d = (lo + hi) / 2; mix = days(d); if (mix.reduce((t, x) => t + x.w * bo3(setP(x.sc)), 0) < elo) lo = d; else hi = d; }
  const sc = {}, M = { fin: {}, tot: new Array(70).fill(0), mar: null, OFF: 40 };
  let ps = 0, anyTb = 0;
  for (const x of mix) {
    const m = matchFromSets(x.sc, need); M.mar ||= new Array(m.mar.length).fill(0);
    for (const [k, p] of Object.entries(x.sc)) sc[k] = (sc[k] || 0) + x.w * p;
    for (const [k, p] of Object.entries(m.fin)) M.fin[k] = (M.fin[k] || 0) + x.w * p;
    m.tot.forEach((p, i) => { M.tot[i] += x.w * p; }); m.mar.forEach((p, i) => { M.mar[i] += x.w * p; });
    ps += x.w * setP(x.sc);
    // A tie-break somewhere in the match: one minus the chance that no set played has one.
    const tb = (x.sc['7-6'] || 0) + (x.sc['6-7'] || 0), sets = Object.entries(m.fin).reduce((t, [k, p]) => t + p * k.split('-').reduce((u, v) => +u + +v, 0), 0);
    anyTb += x.w * (1 - Math.pow(1 - tb, sets));
  }
  const pA = Object.entries(M.fin).reduce((t, [k, p]) => t + (+k.split('-')[0] === need ? p : 0), 0);
  const b = book(), mean = arr => arr.reduce((t, p, k) => t + p * k, 0);
  let g = b.group('Match winner', { cat: 'Main' });
  g('h', `${A.name} win`, pA); g('a', `${B.name} win`, 1 - pA);
  g = b.group('Set score', { cat: 'Main' });
  const fins = Object.entries(M.fin).sort((x, y) => y[1] - x[1]);
  for (const [k, p] of fins) { const [x, y] = k.split('-'); g(`ss_${x}_${y}`, x > y ? `${A.name} ${x}-${y}` : `${B.name} ${y}-${x}`, p); }
  const straight = (M.fin[`${need}-0`] || 0) + (M.fin[`0-${need}`] || 0), setsLine = need + 0.5;
  g = b.group('Total sets', { cat: 'Sets' });
  if (need === 2) { g('sets_ov', 'Over 2.5 (goes to a deciding set)', 1 - straight); g('sets_un', 'Under 2.5 (straight sets)', straight); }
  else { const four = Object.entries(M.fin).reduce((t, [k, p]) => t + (k.split('-').reduce((x, y) => +x + +y, 0) >= 4 ? p : 0), 0); g('sets_ov', 'Over 3.5', four); g('sets_un', 'Under 3.5 (straight sets)', 1 - four); }
  g = b.group('1st set winner', { cat: 'Sets' });
  g('s1_h', A.name, ps); g('s1_a', B.name, 1 - ps);
  const s1 = new Array(14).fill(0);
  for (const [k, p] of Object.entries(sc)) { const [i, j] = k.split('-').map(Number); s1[i + j] += p; }
  const s1L = lineOf(opts, 's1games', 9.5), r1 = overUnder(s1, s1L);
  g = b.group('1st set total games', { lineKey: 's1games', line: s1L, cat: 'Sets' });
  g('s1g_ov', `Over ${s1L}`, r1.over); g('s1g_un', `Under ${s1L}`, r1.under);
  g = b.group('1st set score', { cat: 'Sets' });
  const tops = Object.entries(sc).sort((x, y) => y[1] - x[1]).slice(0, 8);
  for (const [k, p] of tops) { const [i, j] = k.split('-'); g(`s1s_${i}_${j}`, +i > +j ? `${A.name} ${i}-${j}` : `${B.name} ${j}-${i}`, p); }
  g('s1s_other', 'Any other score', 1 - tops.reduce((t, x) => t + x[1], 0));
  const expGames = mean(M.tot), gL = lineOf(opts, 'games', halfLine(expGames)), rg = overUnder(M.tot, gL);
  g = b.group('Total games', { lineKey: 'games', line: gL, cat: 'Games' });
  g('gm_ov', `Over ${gL}`, rg.over); g('gm_un', `Under ${gL}`, rg.under);
  const expMar = mean(M.mar) - M.OFF, hL = lineOf(opts, 'ghcp', halfLine(-expMar));
  let cover = 0, push = 0; M.mar.forEach((p, x) => { const v = x - M.OFF + hL; if (v > 0) cover += p; else if (v === 0) push += p; });
  g = b.group('Games handicap', { lineKey: 'ghcp', line: hL, cat: 'Games' });
  g('gh_h', `${A.name} ${sgn(hL)}`, cover / (1 - push)); g('gh_a', `${B.name} ${sgn(-hL)}`, (1 - cover - push) / (1 - push));
  const expSets = Object.entries(M.fin).reduce((t, [k, p]) => t + p * k.split('-').reduce((x, y) => +x + +y, 0), 0);
  g = b.group('Tie-break in the match', { cat: 'Games' });
  g('tb_y', 'Yes', anyTb); g('tb_n', 'No', 1 - anyTb);
  const eA = Object.entries(M.fin).reduce((t, [k, p]) => t + p * +k.split('-')[0], 0), eB = expSets - eA;
  return { pHome: pA, pDraw: null, pAway: 1 - pA, expHome: eA, expAway: eB, expTotal: expSets, expGames, expGamesMargin: expMar, pSet: ps, bestOf: need * 2 - 1,
    base: { home: eA, away: eB }, periods: {}, ratings: { home: { elo: A.elo }, away: { elo: B.elo } }, markets: b.markets, groups: b.groups, stats: {} };
}
// Rating change after a match. n = matches the player had already played.
function eloUpdate(cfg, eloW, nW, eloL, nL) {
  const exp = 1 / (1 + Math.pow(10, -(eloW - eloL) / 400)), k = n => cfg.kBase / Math.pow(n + 5, 0.4);
  return [eloW + k(nW) * (1 - exp), eloL - k(nL) * (1 - exp)];
}

// opts: { neutral, cfg, lines: {key: number}, avail: {home:{missing,goalieFactor}, away},
//         counts: {statKey: {home:{f,a,n,avg?}, away, avg}}, props: {home:[...], away:[...]} }
// In cups, home and away also carry avg (their own league's scoring average) and k (league strength).
function run(sport, home, away, leagueAvg, opts = {}) {
  const cfg = { ...(opts.cfg || SPORTS[sport]), sport };
  if (cfg.type === 'elo') return tennisModel(cfg, home, away, opts);
  return cfg.type === 'poisson' ? poissonModel(cfg, home, away, leagueAvg, opts) : normalModel(cfg, home, away, leagueAvg, opts);
}

// ---------- One match, set up the way the site shows it ----------
// Shared by the page (app.js) and the pick history (history.js), so the history records exactly
// what the site showed. L = a competition's data file, teams = Map of its team entries by id.
const DAY_MS = 86400000;
function tally(games) { const o = { n: games.length, w: 0, d: 0, l: 0, gf: 0, ga: 0 }; for (const g of games) { o.gf += g.gf; o.ga += g.ga; o[g.gf > g.ga ? 'w' : g.gf < g.ga ? 'l' : 'd']++; } return o; }
// Team numbers derived from the results list. soon: the match is a real upcoming fixture.
function derive(L, teams, t, matchDate, soon) {
  const pl = t.played || [], last = pl[pl.length - 1];
  const res = g => (g.gf > g.ga ? 'W' : g.gf < g.ga ? 'L' : 'D');
  const opps = pl.map(g => teams.get(g.o)?.strength).filter(Number.isFinite);
  let streak = null;
  if (last) { let n = 0; for (let i = pl.length - 1; i >= 0 && res(pl[i]) === res(last); i--) n++; streak = res(last) + n; }
  const rest = last ? (matchDate - new Date(last.d)) / DAY_MS : null;
  return {
    recent: tally(pl.slice(-L.recentN)), form: pl.slice(-8).reverse().map(g => ({ ...g, res: res(g) })),
    homeSplit: tally(pl.filter(g => g.ha === 'h')), awaySplit: tally(pl.filter(g => g.ha === 'a')),
    sos: opps.length ? opps.reduce((a, b) => a + b, 0) / opps.length : null,
    restDays: rest === null ? null : Math.max(0, Math.round(rest)), b2b: soon && rest !== null && rest < 1.5 ? 1 : 0, streak,
    perFor: t.gp ? t.pf / t.gp : 0, perAgainst: t.gp ? t.pa / t.gp : 0,
  };
}
const amDec = am => { am = parseFloat(am); return Number.isFinite(am) && am !== 0 ? (am > 0 ? 1 + am / 100 : 1 + 100 / -am) : null; };
// The live part of a match from the feed's match summary: bookmaker lines, injuries, announced
// line-ups, probable starters, and the latest headlines about either team.
function parseLive(sum, L) {
  const live = { odds: {}, lines: {}, injuries: {}, lineup: {}, provider: null };
  const pc = (sum.pickcenter || [])[0];
  if (pc) {
    live.provider = pc.provider?.name || 'the data feed';
    const put = (k, am) => { const d = amDec(am); if (d) live.odds[k] = +d.toFixed(3); };
    put('h', pc.homeTeamOdds?.moneyLine); put('a', pc.awayTeamOdds?.moneyLine); put('d', pc.drawOdds?.moneyLine);
    const tot = parseFloat(pc.overUnder), sp = parseFloat(pc.spread);
    if (Number.isFinite(tot)) { live.lines.total = tot; put('ov', pc.overOdds); put('un', pc.underOdds); }
    if (Number.isFinite(sp) && L.type === 'normal') { live.lines.spread = sp; put('sp_h', pc.homeTeamOdds?.spreadOdds); put('sp_a', pc.awayTeamOdds?.spreadOdds); }
  }
  const comps = sum.header?.competitions?.[0]?.competitors || [];
  for (const c of comps) { const p = c.probables?.[0]?.athlete?.id; if (p && (c.team?.id || c.id)) (live.probable ||= {})[c.team?.id || c.id] = p; }
  for (const t of sum.injuries || []) if (t.team?.id) live.injuries[t.team.id] = (t.injuries || []).filter(i => i.athlete?.id).map(i => ({ id: i.athlete.id, name: i.athlete.displayName, status: i.status || i.type?.description || '' }));
  for (const r of sum.rosters || []) if (r.team?.id && Array.isArray(r.roster) && r.roster.filter(e => e.starter).length >= 11) {
    live.lineup[r.team.id] = Object.fromEntries(r.roster.filter(e => e.athlete?.id).map(e => [e.athlete.id, e.starter ? 1 : 0.3]));
  }
  const ids = comps.map(c => String(c.team?.id || c.id)), seen = new Set(), news = [];
  const add = a => { if (!a?.headline || seen.has(a.headline)) return; seen.add(a.headline); news.push({ h: a.headline, d: a.published || a.lastModified || null, u: a.links?.web?.href || null, ty: a.type || '' }); };
  if (sum.article?.type === 'Preview') add(sum.article);
  for (const a of sum.news?.articles || []) if ((a.categories || []).some(c => c.type === 'team' && ids.includes(String(c.teamId)))) add(a);
  live.news = news.slice(0, 6);
  return live;
}
// Starting point for a match: prices and lines from the feed (or Prop-Line for tennis), who is
// available from the line-up or injury report, and the likely starting goalie or pitcher.
function matchSetup(L, H, A, fx, live) {
  const st = { odds: {}, lines: {}, avail: { [H.id]: {}, [A.id]: {} }, note: { [H.id]: {}, [A.id]: {} }, goalie: {}, bestOf: fx?.bo || 3 };
  if (L.sport === 'tennis' && fx?.odds) { const flip = fx.h !== H.id; st.odds.h = flip ? fx.odds.a : fx.odds.h; st.odds.a = flip ? fx.odds.h : fx.odds.a; }
  for (const t of [H, A]) {
    const lineup = live?.lineup[t.id], inj = live?.injuries[t.id] || [];
    for (const p of t.profile?.players || []) {
      if (lineup) { st.avail[t.id][p.id] = lineup[p.id] ?? 0; st.note[t.id][p.id] = lineup[p.id] === 1 ? 'Starting' : lineup[p.id] ? 'On the bench' : 'Not in squad'; }
      else { const i = inj.find(x => x.id === p.id); st.avail[t.id][p.id] = i ? statusAvail(i.status) : 1; if (i) st.note[t.id][p.id] = i.status; }
    }
    const gs = t.profile?.goalies || [];
    const g = gs.find(x => x.id === live?.probable?.[t.id]) || gs.find(x => { const i = inj.find(y => y.id === x.id); return !i || statusAvail(i.status) > 0; }) || gs[0];
    if (g) st.goalie[t.id] = g.id;
  }
  if (live) { Object.assign(st.odds, live.odds); Object.assign(st.lines, live.lines); }
  return st;
}
// Run the model for a match. st = {lines, avail, goalie, bestOf}; o = {neutral, matchDate, soon}.
function analyse(L, teams, H, A, st, o) {
  const dH = derive(L, teams, H, o.matchDate, o.soon), dA = derive(L, teams, A, o.matchDate, o.soon);
  if (L.sport === 'tennis') {
    const m = run('tennis', { name: H.name, elo: H.elo }, { name: A.name, elo: A.elo }, null, { bestOf: st.bestOf, tour: L.key, lines: st.lines });
    return { H, A, dH, dA, m, avail: null, baseAvg: null };
  }
  const input = (t, d) => ({ name: t.name, gp: t.gp, pf: t.pf, pa: t.pa, recent: { n: d.recent.n, gf: d.recent.gf, ga: d.recent.ga }, ...(L.cup ? { avg: t.avg, k: t.k } : {}) });
  const baseAvg = L.cup ? (H.avg + A.avg) / 2 : L.leagueAvg;
  const side = (t, d) => ({ missing: missingShare(t.profile, st.avail[t.id]), goalieFactor: goalieFactor(t.profile, st.goalie[t.id]), b2b: d.b2b });
  const opts = { neutral: o.neutral, lines: st.lines, avail: { home: side(H, dH), away: side(A, dA) } };
  opts.counts = {};
  for (const [k] of STATS[L.sport]) {
    const ch = H.counts?.[k], ca = A.counts?.[k], ah = L.cup ? H.savg?.[k] : L.statsAvg?.[k], aa = L.cup ? A.savg?.[k] : L.statsAvg?.[k];
    if (ch?.n >= 4 && ca?.n >= 4 && ah && aa) opts.counts[k] = { home: { ...ch, avg: ah }, away: { ...ca, avg: aa }, avg: (ah + aa) / 2 };
  }
  // Props only for players marked available; a goalie's saves only if he is the chosen starter.
  const ok = t => (t.props || []).filter(p => (p.goalie ? p.id === st.goalie[t.id] : (st.avail[t.id][p.id] ?? 1) >= 0.5));
  if (H.props?.length || A.props?.length) opts.props = { home: ok(H), away: ok(A) };
  const m = run(L.sport, input(H, dH), input(A, dA), baseAvg, opts);
  return { H, A, dH, dA, m, avail: opts.avail, baseAvg };
}
// The model's pick in every market (its most likely outcome) and every player line, most confident
// first. topPicks: the "most confident picks" the page lists and the history grades: 55% or more, at
// most 12, of which at most 4 player lines and 1 per player stat, so near-certain lines such as
// "under 0.5 assists" do not crowd out the main markets.
const TOP_MIN = 0.55, TOP_N = 12, TOP_PROPS = 4;
function pickList(m) {
  const byGroup = {}, out = [];
  for (const k of m.markets) (byGroup[k.group] ||= []).push(k);
  for (const [g, rows] of Object.entries(byGroup)) if (m.groups[g].pick) { const p = rows.reduce((b, r) => (r.prob > b.prob ? r : b)); out.push({ g, key: p.key, label: p.label, prob: p.prob }); }
  for (const p of m.props || []) { const over = p.pOver >= p.pUnder; out.push({ g: `${p.player}: ${p.stat.replace(/ \(.*/, '').toLowerCase()}`, key: p.key + (over ? '_o' : '_u'), label: `${over ? 'Over' : 'Under'} ${p.line}`, prob: Math.max(p.pOver, p.pUnder), prop: p }); }
  return out.sort((a, b) => b.prob - a.prob);
}
function topPicks(m) {
  const out = [], stats = new Set(); let props = 0;
  for (const p of pickList(m)) {
    if (p.prob < TOP_MIN || out.length >= TOP_N) break;
    if (p.prop) { if (props >= TOP_PROPS || stats.has(p.prop.stat)) continue; props++; stats.add(p.prop.stat); }
    out.push(p);
  }
  return out;
}

const API = { SPORTS, STATS, PROPS, eloUpdate, run, applyParams, countDist, overUnder, normCdf, halfLine, missingShare, goalieFactor, statusAvail,
  tally, derive, parseLive, matchSetup, analyse, pickList, topPicks };
if (IS_NODE) module.exports = API; else globalThis.Model = API;
})();
