// Tennis bookmaker prices from Prop-Line (https://prop-line.com). The ESPN feed carries none.
// Needs a free key in the PROPLINE_API_KEY environment variable (a GitHub Actions secret for the
// hourly build); without it nothing is fetched and the tennis files simply have no prices.
// One request returns every upcoming tennis match with each bookmaker's match-winner price.

const URL = 'https://api.prop-line.com/v1/sports/tennis/odds?markets=h2h';
const amToDec = am => (Number.isFinite(am) && am !== 0 ? (am > 0 ? 1 + am / 100 : 1 + 100 / -am) : null);
const median = xs => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Name matching. Bookmakers and ESPN spell players differently ("Sinner J.", "Jannik Sinner",
// "Zhang Shuai" with the family name first), so compare the words of each name.
const PARTICLES = new Set(['de', 'da', 'del', 'van', 'von', 'der', 'den', 'di', 'la', 'le', 'du', 'dos', 'jr']);
const words = name => String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
// How well two spellings fit: 0 = different players. Shared words of 3+ letters count. When both
// names have a first name too, they must agree: written out on both sides, one must start the
// other ("Alex" / "Alexander", but not "Karolina" / "Kristyna" Pliskova); otherwise the initials.
function nameFit(a, b) {
  const A = words(a), B = words(b), shared = A.filter(w => w.length >= 3 && !PARTICLES.has(w) && B.includes(w));
  if (!shared.length) return 0;
  const restA = A.filter(w => !shared.includes(w) && !PARTICLES.has(w)), restB = B.filter(w => !shared.includes(w) && !PARTICLES.has(w));
  if (restA.length && restB.length) {
    const full = restA.some(x => x.length > 1 && restB.some(y => y.length > 1 && (x.startsWith(y) || y.startsWith(x))));
    const initial = restA.some(x => restB.some(y => (x.length === 1 || y.length === 1) && x[0] === y[0]));
    if (!full && !initial) return 0;
  }
  return shared.length + (restA.length && restB.length ? 0.5 : 0);
}

// One match's prices: for every bookmaker with both sides, the decimal prices; then the median.
// `st` (optional) counts how each outcome's side was found, for the build log.
function eventPrices(ev, st) {
  const books = [];
  for (const bk of ev.bookmakers || []) {
    const mk = (bk.markets || []).find(m => m.key === 'h2h' && (m.period == null || m.period === 'full'));
    if (!mk) continue;
    let h = null, a = null;
    for (const o of mk.outcomes || []) {
      const dec = Number.isFinite(o.price_decimal) ? o.price_decimal : amToDec(Number(o.price));
      if (!dec || dec <= 1) continue;
      const side = o.side || (nameFit(o.name, ev.home_team) > nameFit(o.name, ev.away_team) ? 'home' : nameFit(o.name, ev.away_team) > 0 ? 'away' : null);
      if (st) st[o.side ? 'bySide' : side ? 'byName' : 'unplaced']++;
      if (side === 'home') h = dec; else if (side === 'away') a = dec;
    }
    if (h && a && 1 / h + 1 / a > 0.95 && 1 / h + 1 / a < 1.25) books.push({ key: bk.key, h, a }); // drop broken pairs
    else if (st && (h || a)) st.brokenPairs++;
  }
  if (!books.length) return null;
  return { h: +median(books.map(b => b.h)).toFixed(3), a: +median(books.map(b => b.a)).toFixed(3), n: books.length };
}

// The list of events in a response (the docs show a plain array; accept a wrapped one too).
const eventList = body => (Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.events) ? body.events : null);

// Usable events: singles, not started, two named players. `st` (optional) counts what was dropped.
function singles(body, st = {}) {
  const out = [];
  for (const ev of eventList(body) || []) {
    const why = ev.is_outright || !ev.away_team ? 'outright' : ev.live ? 'live'
      : ev.doubles || /doubles/i.test(ev.tournament || '') || /\//.test(ev.home_team + ev.away_team) ? 'doubles' : !ev.home_team ? 'unnamed' : null;
    if (why) { st[why] = (st[why] || 0) + 1; continue; }
    out.push(ev);
  }
  return out;
}

// Put prices on ESPN fixtures: both players must match (in either order) and the start times must
// be within 36 hours of each other (tennis start times are estimates and order-of-play shifts).
// `log` (optional) gets one line per fixture saying what happened.
function attach(fixtures, events, log, st) {
  let matched = 0;
  for (const f of fixtures) {
    let best = null;
    for (const ev of events) {
      if (Math.abs(new Date(ev.commence_time) - new Date(f.d)) > 36 * 3600000) continue;
      const same = Math.min(nameFit(f.hn, ev.home_team), nameFit(f.an, ev.away_team));
      const swap = Math.min(nameFit(f.hn, ev.away_team), nameFit(f.an, ev.home_team));
      const fit = Math.max(same, swap); if (!fit || (best && best.fit >= fit)) continue;
      best = { fit, ev, swapped: swap > same };
    }
    delete f.odds;
    const p = best && eventPrices(best.ev, st);
    if (p) { f.odds = best.swapped ? { h: p.a, a: p.h, n: p.n } : p; matched++; }
    if (!log) continue;
    if (p) log.push(`  priced: ${f.hn} v ${f.an} <- "${best.ev.home_team}" v "${best.ev.away_team}"${best.swapped ? ' (other order)' : ''}, ${p.n} books, ${f.odds.h}/${f.odds.a}`);
    else if (best) log.push(`  found but no usable prices: ${f.hn} v ${f.an} <- "${best.ev.home_team}" v "${best.ev.away_team}"`);
    else {
      const near = events.map(ev => ({ ev, dt: Math.abs(new Date(ev.commence_time) - new Date(f.d)) })).sort((x, y) => x.dt - y.dt).slice(0, 2)
        .map(({ ev, dt }) => `"${ev.home_team}" v "${ev.away_team}" (${(dt / 3600000).toFixed(1)} h apart)`);
      log.push(`  not found: ${f.hn} v ${f.an} [${f.t || ''}]; nearest in time: ${near.join('; ') || 'none'}`);
    }
  }
  return matched;
}

// Fetch and attach. Returns lines for the build log (never the key or the whole response); never throws.
async function addTennisPrices(datasets) {
  const key = process.env.PROPLINE_API_KEY;
  if (!key) return 'Tennis prices: skipped (no PROPLINE_API_KEY set)';
  try {
    const r = await fetch(URL, { headers: { 'X-API-Key': key, Accept: 'application/json' } });
    const left = r.headers.get('x-daily-remaining');
    if (!r.ok) { const b = await r.json().catch(() => ({})); return `Tennis prices: FAILED (HTTP ${r.status} ${b?.detail?.error || ''})`; }
    const body = await r.json(), list = eventList(body);
    if (!list) return `Tennis prices: FAILED (unexpected response: ${Array.isArray(body) ? 'array' : typeof body} with keys ${Object.keys(body || {}).slice(0, 10).join(', ')})`;
    const dropped = {}, st = { bySide: 0, byName: 0, unplaced: 0, brokenPairs: 0 }, events = singles(body, dropped), at = new Date().toISOString();
    const tours = {}; for (const ev of events) tours[ev.tour || 'none'] = (tours[ev.tour || 'none'] || 0) + 1;
    const out = [], detail = [];
    for (const d of datasets) { const n = attach(d.fixtures, events, detail, st); d.pricesAt = at; out.push(`${d.key} ${n}/${d.fixtures.length} matches priced`); }
    const lines = [
      `Tennis prices: ${list.length} events from Prop-Line, ${events.length} upcoming singles (dropped: ${JSON.stringify(dropped)}; by tour: ${JSON.stringify(tours)}); ${out.join(', ')}; ${left ?? '?'} requests left today`,
      `  outcome sides: ${st.bySide} given, ${st.byName} by name, ${st.unplaced} unplaced; ${st.brokenPairs} bookmaker pairs dropped as broken`,
      ...detail.slice(0, 25), ...(detail.length > 25 ? [`  ... ${detail.length - 25} more`] : [])];
    return lines.join('\n');
  } catch (e) { return `Tennis prices: FAILED (${e.message})`; }
}

module.exports = { addTennisPrices, attach, singles, eventPrices, nameFit };
