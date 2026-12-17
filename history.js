// Pick history and today's team news. Runs after build-data.js on every update (every 15 minutes):
//  1. Lock: for each match starting in the next 24 hours, record what the site shows right now, using
//     the same code as the page (model.matchSetup + model.analyse) and the feed's live details (odds,
//     injuries, line-ups). A match is locked again on every update until it starts, so the record is
//     the last view before kick-off. Once a match has started its record is never changed.
//  2. Grade: once a match is over, settle every locked pick against the result (same rules as the backtest).
//  3. Review: note where it went wrong: upsets, scoring against expectation, players who were expected
//     to play but did not (or the other way round), a different starting goalie or pitcher, team-stat
//     picks that missed by a lot, and whether the bookmaker saw it coming.
// Records are kept on the pick-history branch, which the workflow checks out into ./history. The page
// reads a trimmed copy (public/data/history.json) and the team news (public/data/news.json).
// Run: node history.js
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');
const tennis = require('./tennis');

// HISTORY_DIR and HISTORY_LOCK_AT (a time to lock as if it were then) are for testing only.
const OUT = path.join(__dirname, 'public', 'data'), DIR = process.env.HISTORY_DIR || path.join(__dirname, 'history'), PICKS = path.join(DIR, 'picks');
const TEST_LOCK = process.env.HISTORY_LOCK_AT ? new Date(process.env.HISTORY_LOCK_AT).getTime() : null;
const HOUR = 3600000, DAY = 24 * HOUR, AHEAD = DAY, GIVE_UP = 3 * DAY;
const EDGE = 0.05; // a "value" pick: the model's chance x the price - 1 is at least this
const r3 = x => Math.round(x * 1000) / 1000, pct = p => Math.round(p * 100) + '%';
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const STAT_RE = /^(co|cd|sh|sot|fo|of|tk|sv|ht|bk|pim|reb|ast|tpm|to|stl|blk|yds|pyd|ryd|fd|hit|hr|so|bb)_(ov|un)$/;
const BIG_MISS = { soccer: 1.5, hockey: 2, baseball: 3, basketball: 12, football: 10 }; // goals/points away from expected worth a mention

// ---------- Lock ----------
async function lock(records, now) {
  const fixtures = read(path.join(OUT, 'fixtures.json')).filter(f => { const t = new Date(f.d).getTime(); return t > now && t <= now + AHEAD; });
  const files = new Map(), news = [];
  const load = c => { if (!files.has(c)) { try { const L = read(path.join(OUT, `${c}.json`)); files.set(c, { L, teams: new Map(L.teams.map(t => [t.id, t])) }); } catch { files.set(c, null); } } return files.get(c); };
  let locked = 0, skipped = 0;
  await lib.pool(fixtures, 8, async f => {
    const file = load(f.c); if (!file) { skipped++; return; }
    const { L, teams } = file, H = teams.get(f.h), A = teams.get(f.a), isT = L.sport === 'tennis';
    if (!H || !A || (isT ? !H.n || !A.n : !H.gp || !A.gp)) { skipped++; return; }
    const key = `${f.c}:${f.id}`, old = records.get(key);
    if (old && new Date(old.d).getTime() <= now) return; // already started: never touched again
    const fx = L.fixtures.find(x => x.id === f.id) || f;
    let live = null;
    if (!isT) {
      const sum = await lib.get(`/site/v2/sports/${L.sport}/${L.key}/summary?event=${f.id}`).catch(() => null);
      const state = sum?.header?.competitions?.[0]?.status?.type?.state;
      if (sum && state && state !== 'pre' && !TEST_LOCK) return; // it has started since the fixture list was made
      if (sum) live = model.parseLive(sum, L);
    }
    const st = model.matchSetup(L, H, A, fx, live);
    const r = model.analyse(L, teams, H, A, st, { neutral: !!f.n, matchDate: new Date(f.d), soon: true });
    const rec = record(L, f, H, A, st, r, live, now);
    const same = old && JSON.stringify({ ...old, at: 0 }) === JSON.stringify({ ...rec, at: 0 });
    if (!same) records.set(key, rec);
    locked++;
    news.push(newsEntry(L, f, H, A, st, live, rec));
  });
  return { locked, skipped, due: fixtures.length, news };
}

function record(L, f, H, A, st, r, live, now) {
  const m = r.m, cfg = model.SPORTS[L.sport], keys = cfg.draw ? ['h', 'd', 'a'] : ['h', 'a'];
  const prob = Object.fromEntries(m.markets.map(k => [k.key, k.prob])), group = Object.fromEntries(m.markets.map(k => [k.key, k]));
  const pk = keys.reduce((b, k) => (prob[k] > prob[b] ? k : b));
  const rec = { id: f.id, c: f.c, s: L.sport, d: f.d, h: H.id, a: A.id, hn: H.name, an: A.name, at: new Date(now).toISOString(),
    e: [r3(m.expHome), r3(m.expAway)], p: Object.fromEntries(keys.map(k => [k, r3(prob[k])])), pk };
  if (f.n) rec.n = 1;
  if (L.sport === 'tennis') rec.bo = st.bestOf;
  // The bookmaker's chance for the result, margin removed, when every result has a price.
  if (keys.every(k => st.odds[k] > 1)) { const inv = keys.map(k => 1 / st.odds[k]), s = inv.reduce((a, b) => a + b, 0); rec.bk = Object.fromEntries(keys.map((k, i) => [k, r3(inv[i] / s)])); }
  const odds = Object.fromEntries(Object.entries(st.odds).filter(([k]) => /^(h|d|a|ov|un|sp_h|sp_a)$/.test(k)));
  if (Object.keys(odds).length) rec.o = odds;
  // The page's "most confident picks" (model.topPicks).
  const famOf = p => (p.prop ? `Player: ${p.prop.stat}` : p.g.startsWith(H.name + ' ') ? 'Team ' + p.g.slice(H.name.length + 1) : p.g.startsWith(A.name + ' ') ? 'Team ' + p.g.slice(A.name.length + 1) : p.g);
  rec.top = model.topPicks(m).map(p => {
    const x = { k: p.key, g: p.g, l: p.label, p: r3(p.prob), f: famOf(p) };
    if (p.prop) x.pr = { id: p.prop.playerId, sk: p.prop.sk, side: p.prop.side, line: p.prop.line, mean: r3(p.prop.mean) };
    return x;
  });
  // Value picks: the model's chance beats the bookmaker's price by 5% or more.
  rec.val = Object.entries(st.odds).filter(([k, o]) => prob[k] != null && prob[k] * o - 1 >= EDGE)
    .map(([k, o]) => ({ k, g: group[k].group, l: group[k].label, p: r3(prob[k]), o, f: famOf({ g: group[k].group }) }));
  rec.lines = Object.fromEntries(Object.values(m.groups).filter(g => g.lineKey && g.line != null).map(g => [g.lineKey, g.line]));
  rec.mk = m.markets.map(k => k.key).filter(k => /^(cs|s1s)_\d|_d$/.test(k));
  const statKeys = new Set(rec.top.map(p => STAT_RE.exec(p.k)?.[1]).filter(Boolean));
  if (statKeys.size) rec.ts = Object.fromEntries([...statKeys].filter(k => m.stats?.[k]).map(k => [k, [r3(m.stats[k].home), r3(m.stats[k].away)]]));
  // Who the model expected to play (the 8 most important players each side) and the starter.
  if (r.avail) {
    rec.av = {};
    for (const [side, t] of [['h', H], ['a', A]]) {
      const ps = (t.profile?.players || []).slice(0, 8).map(p => [p.id, p.name, r3(p.importance), r3(st.avail[t.id][p.id] ?? 1)]);
      rec.av[side] = { ms: r3(r.avail[side === 'h' ? 'home' : 'away'].missing), ps };
      const g = (t.profile?.goalies || []).find(x => x.id === st.goalie[t.id]);
      if (g) (rec.gk ||= {})[side] = [g.id, g.name];
    }
  }
  if (live?.lineup && (live.lineup[H.id] || live.lineup[A.id])) rec.lu = 1;
  return rec;
}

// Today's team news for one match: injuries with how much each player usually contributes, the
// announced line-up, and headlines about either team.
function newsEntry(L, f, H, A, st, live, rec) {
  const side = t => {
    const prof = new Map((t.profile?.players || []).map(p => [p.id, p]));
    const inj = (live?.injuries[t.id] || []).map(i => ({ n: i.name, s: i.status, imp: prof.get(i.id) ? r3(prof.get(i.id).importance) : null }))
      .sort((x, y) => (y.imp ?? -1) - (x.imp ?? -1));
    return { inj, ms: rec.av ? rec.av[t === H ? 'h' : 'a'].ms : null, lu: !!live?.lineup[t.id] };
  };
  return { c: f.c, id: f.id, d: f.d, h: H.id, a: A.id, hn: H.name, an: A.name, p: rec.p, pk: rec.pk, e: rec.e, bk: rec.bk || null, home: side(H), away: side(A), news: live?.news || [] };
}

// ---------- Grade ----------
const monthCache = new Map();
async function tennisMatch(r) {
  const t = new Date(r.d), months = [[t.getUTCFullYear(), t.getUTCMonth() + 1]];
  const t2 = new Date(t.getTime() + 2 * DAY); if (t2.getUTCMonth() !== t.getUTCMonth()) months.push([t2.getUTCFullYear(), t2.getUTCMonth() + 1]);
  for (const [y, m] of months) {
    const k = `${r.c}${y}${m}`;
    if (!monthCache.has(k)) monthCache.set(k, await tennis.monthMatches(r.c, y, m).catch(() => []));
    const hit = monthCache.get(k).find(x => x.id === r.id); if (hit) return hit;
  }
  return null;
}

// Settle one record. Returns false while the match is not over yet.
async function grade(r, now) {
  const stand = { groups: Object.fromEntries(Object.entries(r.lines || {}).map(([k, v]) => [k, { lineKey: k, line: v }])), markets: (r.mk || []).map(key => ({ key })) };
  const late = now - new Date(r.d).getTime() > GIVE_UP;
  let settle, sc, box = null;
  if (r.s === 'tennis') {
    const m = await tennisMatch(r);
    if (!m || m.st === 'P' || m.st === 'X') { if (late) { r.st = 'void'; r.why = 'Not played'; } return late; }
    if (m.st === 'W' || m.a !== r.h) { r.st = 'void'; r.why = m.st === 'W' ? 'Walkover' : 'Players listed the other way round'; return true; }
    const sa = m.sets.filter(s => s[0] > s[1]).length, sb = m.sets.filter(s => s[1] > s[0]).length;
    sc = [sa, sb]; r.sets = m.sets.map(s => s.join('-')).join(' '); if (m.st === 'R') r.ret = 1;
    r.res = m.w === 'a' ? 'h' : 'a';
    settle = k => tennis.settle(k, stand, m);
  } else {
    const sum = await lib.get(`/site/v2/sports/${r.s}/${r.c}/summary?event=${r.id}`).catch(() => null);
    const comp = sum?.header?.competitions?.[0], type = comp?.status?.type;
    if (!type?.completed) {
      if (/POSTPONED|CANCEL|ABANDON|SUSPEND|FORFEIT/.test(type?.name || '') || late) { r.st = 'void'; r.why = type?.description || 'Not played'; return true; }
      return false;
    }
    const score = id => { const c = (comp.competitors || []).find(x => String(x.team?.id || x.id) === String(id)); return c ? Number(c.score) : NaN; };
    let hs = score(r.h), as = score(r.a);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) return false;
    const b = lib.extractBox(r.s, sum), bH = b[r.h], bA = b[r.a];
    // Soccer games that went to extra time settle on the 90 minutes, as bookmakers do.
    if (r.s === 'soccer' && bH?.per?.length > 2 && bA?.per?.length > 2) { r.full = [hs, as]; hs = bH.per[0] + bH.per[1]; as = bA.per[0] + bA.per[1]; }
    sc = [hs, as]; box = { home: bH, away: bA };
    r.res = hs > as ? 'h' : hs < as ? 'a' : 'd';
    const cfg = model.SPORTS[r.s], snap = { g: { hs, as }, box: bH && bA ? box : null };
    settle = k => lib.settle(k, stand, snap, cfg);
  }
  const propWon = p => {
    const v = lib.propActual(r.s, box?.[p.pr.side], { playerId: p.pr.id, sk: p.pr.sk, line: p.pr.line });
    return v == null || v === p.pr.line ? null : (v > p.pr.line) === p.k.endsWith('_o');
  };
  const won = p => { try { const w = p.pr ? propWon(p) : settle(p.k); return w == null ? null : !!w; } catch { return null; } };
  r.sc = sc; r.st = 'done'; r.gradedAt = new Date(now).toISOString();
  r.ok = { pk: won({ k: r.pk }) };
  if (r.bk) { const bf = Object.keys(r.bk).reduce((x, y) => (r.bk[y] > r.bk[x] ? y : x)); r.bf = bf; r.ok.bk = won({ k: bf }); }
  for (const p of r.top) p.w = won(p);
  for (const p of r.val) p.w = won(p);
  r.rv = review(r, box);
  return true;
}

// ---------- Review: where it went wrong (or right) ----------
function review(r, box) {
  const out = [], isT = r.s === 'tennis', cfg = model.SPORTS[r.s];
  const poss = n => (/s$/.test(n) ? n + "'" : n + "'s"), nm = k => (k === 'h' ? r.hn : r.an), pickTxt = k => (k === 'd' ? 'a draw' : `${nm(k)} to win`), happened = k => (k === 'd' ? 'a draw' : `${nm(k)} winning`);
  const dp = r.s === 'basketball' || r.s === 'football' ? 0 : 1;
  out.push(isT
    ? `${r.res === 'h' ? r.hn : r.an} won ${Math.max(...r.sc)}–${Math.min(...r.sc)} in sets${r.sets ? ` (${r.sets})` : ''}${r.ret ? ', by retirement' : ''}. The model expected about ${r.e[0].toFixed(1)}–${r.e[1].toFixed(1)} in sets.`
    : `Final score ${r.sc[0]}–${r.sc[1]}${r.full ? (r.full[0] === r.sc[0] && r.full[1] === r.sc[1] ? ' after 90 minutes, still level after extra time' : ` after 90 minutes (${r.full[0]}–${r.full[1]} after extra time)`) : ''}. The model expected ${r.e[0].toFixed(dp)}–${r.e[1].toFixed(dp)}.`);
  const pAct = r.p[r.res];
  if (r.ok.pk === true) out.push(`Result pick right: ${pickTxt(r.pk)} (${pct(r.p[r.pk])}).`);
  else if (r.ok.pk === false) {
    out.push(`Result pick wrong: it picked ${pickTxt(r.pk)} (${pct(r.p[r.pk])}). What happened, ${happened(r.res)}, had ${pct(pAct ?? 0)}${pAct != null && pAct < 0.25 ? ': an upset by its numbers' : ''}.`);
    if (r.bk) out.push(r.bf === r.res ? `The bookmaker had it right: ${happened(r.res)} was their favourite (${pct(r.bk[r.res])}). When the model and the price disagree, the price is usually closer.` : `The bookmaker missed it too: their favourite was ${pickTxt(r.bf)} (${pct(r.bk[r.bf])}).`);
  }
  // Scoring against what was expected
  if (!isT) {
    const big = BIG_MISS[r.s] || 2, unit = cfg.unit || 'points';
    for (const [i, k] of [[0, 'h'], [1, 'a']]) { const diff = r.sc[i] - r.e[i]; if (Math.abs(diff) >= big) out.push(`${nm(k)} scored ${r.sc[i]} ${unit}, ${Math.abs(diff).toFixed(dp)} ${diff > 0 ? 'more' : 'fewer'} than expected.`); }
  }
  // Players: expected to play but did not, or treated as out but played
  if (box && r.av) {
    const lines = [];
    for (const [side, key] of [['h', 'home'], ['a', 'away']]) {
      const b = box[key]; if (!b?.players?.length) continue;
      const played = lib.availFromBox(r.s, b), team = nm(side);
      for (const [id, name, imp, av] of r.av[side].ps) {
        if (imp < 0.05) continue;
        const act = played[id] ?? 0;
        if (av >= 0.5 && act === 0) lines.push([imp, `${name} (${pct(imp)} of ${poss(team)} usual output) was expected to play but ${r.s === 'soccer' ? 'was not in the squad' : 'did not play'}.`]);
        else if (r.s === 'soccer' && av >= 0.75 && act > 0 && act < 1) lines.push([imp * 0.6, `${name} (${pct(imp)} of ${poss(team)} usual output) was expected to start but was only on the bench.`]);
        else if (av < 0.5 && act >= 1) lines.push([imp, `${name} (${pct(imp)} of ${poss(team)} usual output) was treated as out but played.`]);
      }
      const g = r.gk?.[side], actual = lib.startingGoalie(b);
      if (g && actual && actual !== g[0]) { const who = (b.goalies || []).find(x => x.id === actual)?.n || 'someone else'; lines.push([0.2, `${team}: the model expected ${g[1]} to start ${r.s === 'baseball' ? 'on the mound' : 'in goal'}, but ${who} did.`]); }
    }
    lines.sort((x, y) => y[0] - x[0]).slice(0, 4).forEach(x => out.push(x[1]));
  }
  // Team-stat picks that missed by a lot
  if (box?.home?.ts && box?.away?.ts) {
    for (const p of r.top) {
      const x = STAT_RE.exec(p.k); if (!x || p.w !== false || !r.ts?.[x[1]]) continue;
      const act = (box.home.ts[x[1]] ?? NaN) + (box.away.ts[x[1]] ?? NaN), exp = r.ts[x[1]][0] + r.ts[x[1]][1];
      if (Number.isFinite(act) && Math.abs(act - exp) >= Math.max(2, exp * 0.2)) out.push(`${p.g}: expected about ${exp.toFixed(1)}, there were ${act}, so ${p.l.toLowerCase()} missed.`);
    }
  }
  const graded = r.top.filter(p => p.w != null), right = graded.filter(p => p.w).length;
  if (graded.length) out.push(`${right} of ${graded.length} confident picks right${right === graded.length ? '.' : `. Missed: ${graded.filter(p => !p.w).slice(0, 4).map(p => `${p.l} (${p.g})`).join('; ')}${graded.length - right > 4 ? '…' : ''}.`}`);
  const vg = r.val.filter(p => p.w != null);
  if (vg.length) { const pl = vg.reduce((s, p) => s + (p.w ? p.o - 1 : -1), 0); out.push(`Value picks (model above the price): ${vg.filter(p => p.w).length} of ${vg.length} won, ${pl >= 0 ? '+' : ''}${pl.toFixed(2)} units at 1 unit each.`); }
  return out;
}

// ---------- Totals and patterns for the page ----------
function summarise(all) {
  const done = all.filter(r => r.st === 'done');
  const blank = () => ({ games: 0, pk: 0, pkHit: 0, bkGames: 0, bkHit: 0, mdlOnBk: 0, top: 0, topHit: 0, topSaid: 0, val: 0, valWon: 0, valProfit: 0 });
  const add = (t, r) => {
    t.games++;
    if (r.ok.pk != null) { t.pk++; t.pkHit += r.ok.pk ? 1 : 0; }
    if (r.ok.bk != null && r.ok.pk != null) { t.bkGames++; t.bkHit += r.ok.bk ? 1 : 0; t.mdlOnBk += r.ok.pk ? 1 : 0; }
    for (const p of r.top) if (p.w != null) { t.top++; t.topHit += p.w ? 1 : 0; t.topSaid += p.p; }
    for (const p of r.val) if (p.w != null) { t.val++; t.valWon += p.w ? 1 : 0; t.valProfit += p.w ? p.o - 1 : -1; }
  };
  const all_ = blank(), bySport = {}, byComp = {}, fam = {};
  for (const r of done) {
    add(all_, r); add(bySport[r.s] ||= blank(), r); add(byComp[r.c] ||= blank(), r);
    for (const p of r.top) if (p.w != null) { const f = (fam[p.f] ||= { n: 0, hit: 0, said: 0 }); f.n++; f.hit += p.w ? 1 : 0; f.said += p.p; }
  }
  const round = t => { for (const k of ['topSaid', 'valProfit']) t[k] = r3(t[k]); return t; };
  [all_, ...Object.values(bySport), ...Object.values(byComp)].forEach(round);
  const families = Object.entries(fam).map(([f, v]) => ({ f, n: v.n, hit: r3(v.hit / v.n), said: r3(v.said / v.n) })).sort((a, b) => b.n - a.n);
  // Where it goes wrong, across all graded matches
  const patterns = [];
  if (all_.bkGames >= 10) patterns.push(all_.bkHit > all_.mdlOnBk ? `Result picks: the bookmaker's favourite won ${all_.bkHit} of ${all_.bkGames} games with prices, the model's pick ${all_.mdlOnBk}. The price is ahead.` : `Result picks: the model's pick won ${all_.mdlOnBk} of ${all_.bkGames} games with prices, the bookmaker's favourite ${all_.bkHit}.`);
  for (const f of families.filter(x => x.n >= 15 && x.said - x.hit >= 0.08).slice(0, 5)) patterns.push(`${f.f}: these picks said ${pct(f.said)} on average but were right ${pct(f.hit)} of ${f.n}. The model is too confident here.`);
  for (const f of families.filter(x => x.n >= 15 && x.hit - x.said >= 0.08).slice(0, 3)) patterns.push(`${f.f}: right ${pct(f.hit)} of ${f.n}, more than the ${pct(f.said)} the model said.`);
  const absent = done.filter(r => (r.rv || []).some(x => /expected to play but|expected to start but/.test(x))).length;
  if (done.length >= 10 && absent) patterns.push(`In ${absent} of ${done.length} matches a regular the model expected to play did not start. The model only knows what the injury report and line-up said at the time it locked.`);
  const upsets = done.filter(r => r.ok.pk === false && r.p[r.res] < 0.25).length;
  if (done.length >= 10) patterns.push(`Upsets by the model's numbers (the result had under 25%): ${upsets} of ${done.length} matches.`);
  if (all_.val >= 10) patterns.push(`Value picks (model above the price by 5% or more): ${all_.valWon} of ${all_.val} won, ${all_.valProfit >= 0 ? '+' : ''}${all_.valProfit.toFixed(1)} units at 1 unit each.`);
  return { totals: all_, bySport, byComp, families: families.slice(0, 40), patterns };
}

// ---------- Storage on the pick-history branch ----------
const dayOf = d => new Date(d).toISOString().slice(0, 10);
function loadRecords() {
  const records = new Map();
  if (!fs.existsSync(PICKS)) fs.mkdirSync(PICKS, { recursive: true });
  for (const f of fs.readdirSync(PICKS).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))) {
    const obj = read(path.join(PICKS, f)); // a file that will not parse stops the run, so nothing is overwritten
    for (const [k, v] of Object.entries(obj)) records.set(k, v);
  }
  return records;
}
function saveRecords(records, before) {
  if (records.size < before) throw new Error(`refusing to save: ${records.size} records, fewer than the ${before} loaded`);
  const byDay = {};
  for (const [k, v] of records) (byDay[dayOf(v.d)] ||= {})[k] = v;
  for (const [m, obj] of Object.entries(byDay)) {
    const sorted = Object.fromEntries(Object.entries(obj).sort((x, y) => new Date(x[1].d) - new Date(y[1].d) || (x[0] < y[0] ? -1 : 1)));
    const file = path.join(PICKS, `${m}.json`), text = JSON.stringify(sorted).replace(/},"(?=[a-z0-9._]+:\d)/g, '},\n"');
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) fs.writeFileSync(file, text);
  }
}

(async () => {
  const now = Date.now(), haveHistory = fs.existsSync(path.join(DIR, 'README.md'));
  const records = haveHistory ? loadRecords() : new Map(), before = records.size;
  const L = await lock(records, TEST_LOCK || now);
  L.news.sort((x, y) => new Date(x.d) - new Date(y.d) || (x.hn < y.hn ? -1 : 1));
  fs.writeFileSync(path.join(OUT, 'news.json'), JSON.stringify({ generated: new Date(now).toISOString(), matches: L.news }));
  console.log(`Team news: ${L.news.length} matches. Locked ${L.locked} of ${L.due} matches starting in the next 24 hours (${L.skipped} not in the data).`);
  if (!haveHistory) { console.log('No pick history folder (the pick-history branch was not checked out): history not updated.'); return; }

  const open = [...records.values()].filter(r => !r.st && new Date(r.d).getTime() < now - 100 * 60000); // started at least 100 minutes ago
  let graded = 0, voided = 0;
  await lib.pool(open, 6, async r => { try { if (await grade(r, now)) r.st === 'void' ? voided++ : graded++; } catch (e) { console.log(`Could not grade ${r.c} ${r.id}: ${e.message}`); } });
  console.log(`Graded ${graded} finished matches${voided ? `, ${voided} not played` : ''}; ${open.length - graded - voided} still waiting for a result.`);
  saveRecords(records, before);

  const all = [...records.values()], cut = now - 7 * DAY;
  const recent = all.filter(r => (r.st === 'done' && new Date(r.d) > cut) || (!r.st && new Date(r.d).getTime() > now - 2 * DAY))
    .sort((x, y) => new Date(y.d) - new Date(x.d)).slice(0, 300)
    .map(({ lines, mk, ts, av, gk, at, gradedAt, ...r }) => ({ ...r, top: r.top.map(({ g, l, p, w }) => ({ g, l, p, w })), val: r.val.map(({ g, l, p, o, w }) => ({ g, l, p, o, w })) }));
  const started = all.reduce((m, r) => Math.min(m, new Date(r.at).getTime()), now);
  fs.writeFileSync(path.join(OUT, 'history.json'), JSON.stringify({ generated: new Date(now).toISOString(), since: new Date(started).toISOString(), count: all.length, ...summarise(all), recent }));
  console.log(`Pick history: ${all.length} matches on record (${all.filter(r => r.st === 'done').length} graded).`);
})().catch(e => { console.error('Pick history FAILED:', e.message); process.exit(1); });
