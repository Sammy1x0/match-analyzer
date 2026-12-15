// Probability models. Two families:
//  - "poisson": low-scoring sports (soccer, hockey). Each side's goals follow a Poisson
//    distribution whose mean comes from attack/defence strength relative to the league.
//  - "normal": high-scoring sports (basketball, American football). The final margin and
//    total are treated as normally distributed around the expected values.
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
  soccer: [['co', 'corners', 'Corners'], ['cd', 'bookings', 'Bookings'], ['sh', 'shots', 'Shots'], ['sot', 'shots on target', 'Shots'],
    ['fo', 'fouls', 'Fouls, offsides, tackles, saves'], ['of', 'offsides', 'Fouls, offsides, tackles, saves'], ['tk', 'tackles', 'Fouls, offsides, tackles, saves'], ['sv', 'goalkeeper saves', 'Fouls, offsides, tackles, saves']],
  hockey: [['sh', 'shots on goal', 'Team stats'], ['ht', 'hits', 'Team stats'], ['bk', 'blocked shots', 'Team stats'], ['pim', 'penalty minutes', 'Team stats']],
  basketball: [['reb', 'rebounds', 'Team stats'], ['ast', 'assists', 'Team stats'], ['tpm', '3-pointers made', 'Team stats'], ['to', 'turnovers', 'Team stats'], ['stl', 'steals', 'Team stats'], ['blk', 'blocks', 'Team stats']],
  football: [['yds', 'total yards', 'Team stats'], ['pyd', 'passing yards', 'Team stats'], ['ryd', 'rushing yards', 'Team stats'], ['fd', 'first downs', 'Team stats'], ['to', 'turnovers', 'Team stats']],
};
const STAT_DEFAULT = { prior: 12, homeF: 1, awayF: 1, disp: 1.2 };
// Player props per sport: [key, label, scales with the team's expected scoring, smallest average worth listing].
const PROPS = {
  basketball: [['pts', 'Points', 1, 2], ['reb', 'Rebounds', 0, 1], ['ast', 'Assists', 1, 1], ['tpm', '3-pointers made', 1, 0.4], ['stl', 'Steals', 0, 0.4], ['blk', 'Blocks', 0, 0.4], ['to', 'Turnovers', 0, 0.6], ['pra', 'Points + rebounds + assists', 1, 4]],
  soccer: [['sh', 'Shots', 1, 0.5], ['sot', 'Shots on target', 1, 0.25], ['g', 'Goals (over 0.5 = to score)', 1, 0.12], ['a', 'Assists', 1, 0.1], ['fc', 'Fouls committed', 0, 0.5], ['cd', 'Cards (over 0.5 = to be booked)', 0, 0.12], ['sv', 'Saves', 0, 1]],
  hockey: [['sog', 'Shots on goal', 1, 0.8], ['pts', 'Points', 1, 0.3], ['g', 'Goals (over 0.5 = to score)', 1, 0.15], ['a', 'Assists', 1, 0.2], ['sv', 'Saves', 0, 10]],
  football: [['pyd', 'Passing yards', 1, 80], ['ptd', 'Passing touchdowns', 1, 0.5], ['cmp', 'Completions', 0, 8], ['ryd', 'Rushing yards', 1, 15], ['rec', 'Receptions', 0, 1.5], ['recyd', 'Receiving yards', 1, 15], ['td', 'Touchdowns (rushing + receiving)', 1, 0.2]],
};

function applyParams(measured) {
  for (const s of Object.keys(measured || {})) if (SPORTS[s]) for (const [k, v] of Object.entries(measured[s])) SPORTS[s][k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...SPORTS[s][k], ...v } : v;
}
if (IS_NODE) { try { applyParams(require('./params.json')); } catch { /* params.json not generated yet: defaults above apply */ } }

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
  let g = b.group(`Total ${name}`, { lineKey: prefix, line, cat });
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

  const MAX = 12;
  const grid = [];
  let sum = 0;
  for (let i = 0; i <= MAX; i++) {
    grid.push([]);
    for (let j = 0; j <= MAX; j++) {
      let p = poissonPmf(lh, i) * poissonPmf(la, j);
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
    g = b.group('Moneyline (incl. overtime)');
    g('h', `${home.name} win`, mlH); g('a', `${away.name} win`, mlA);
    g = b.group('Regulation time result');
    g('r_h', `${home.name} in regulation`, pH); g('r_d', 'Level after regulation', pD); g('r_a', `${away.name} in regulation`, pA);
    // Overtime wins are always by one goal, so -1.5 needs a two-goal regulation win.
    g = b.group('Puck line', { pick: false });
    g('pl_h_m', `${home.name} -1.5`, h2); g('pl_a_p', `${away.name} +1.5`, 1 - h2);
    g('pl_a_m', `${away.name} -1.5`, a2); g('pl_h_p', `${home.name} +1.5`, 1 - a2);
  }
  g = b.group('Total goals', { lineKey: 'total', line: totalLine });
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

  if (!cfg.draw) odd += pD; // a game level after regulation ends with one more goal
  g = b.group('Total goals odd / even');
  g('odd', 'Odd', odd); g('even', 'Even', 1 - odd);
  // Each team's own goals
  for (const [side, team, lam] of [['h', home, lh], ['a', away, la]]) {
    const lk = `tt_${side}`, L = lineOf(opts, lk, halfLine(lam)), r = overUnder(countDist(lam, 1, 15), L);
    g = b.group(`${team.name} goals`, { lineKey: lk, line: L });
    g(`${lk}_ov`, `Over ${L}`, r.over); g(`${lk}_un`, `Under ${L}`, r.under);
  }
  // First half / first period: the same model on that period's share of the goals.
  const periods = {};
  if (cfg.p1) {
    const s = cfg.p1.share, ph = countDist(lh * s, 1, 8), pa = countDist(la * s, 1, 8), tot = new Array(17).fill(0);
    let w = 0, d = 0, l = 0;
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) { const p = ph[i] * pa[j]; tot[i + j] += p; if (i > j) w += p; else if (i === j) d += p; else l += p; }
    periods.p1 = { home: lh * s, away: la * s };
    g = b.group(`${cfg.p1.label} result`);
    g('p1_h', home.name, w); g('p1_d', 'Level', d); g('p1_a', away.name, l);
    const L = lineOf(opts, 'p1_total', halfLine((lh + la) * s)), r = overUnder(tot, L);
    g = b.group(`${cfg.p1.label} goals`, { lineKey: 'p1_total', line: L });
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

// opts: { neutral, cfg, lines: {key: number}, avail: {home:{missing,goalieFactor}, away},
//         counts: {statKey: {home:{f,a,n,avg?}, away, avg}}, props: {home:[...], away:[...]} }
// In cups, home and away also carry avg (their own league's scoring average) and k (league strength).
function run(sport, home, away, leagueAvg, opts = {}) {
  const cfg = { ...(opts.cfg || SPORTS[sport]), sport };
  return cfg.type === 'poisson' ? poissonModel(cfg, home, away, leagueAvg, opts) : normalModel(cfg, home, away, leagueAvg, opts);
}

const API = { SPORTS, STATS, PROPS, run, applyParams, countDist, overUnder, normCdf, halfLine, missingShare, goalieFactor, statusAvail };
if (IS_NODE) module.exports = API; else globalThis.Model = API;
})();
