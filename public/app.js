// Match Analyzer front end. Reads the prebuilt data files, runs the model in the browser,
// and makes one live request per match for bookmaker lines, injuries and line-ups. Each match you
// open is saved on the device (localStorage), so opening it again is instant.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (p, d = 0) => (p * 100).toFixed(d) + '%';
const getJSON = async u => { const r = await fetch(u); if (!r.ok) throw new Error(`Could not load ${u} (${r.status})`); return r.json(); };
const FEED = 'https://site.api.espn.com/apis/site/v2/sports/';
const DAY = 86400000;

let index = null, L = null, teamMap = new Map(), FX = [], fxDay = null;
// NEWS: today's team news and the model's lean for matches in the next 24 hours (news.json, from the
// update). HIST: the pick history (history.json), loaded when the History tab opens.
let NEWS = { matches: [] }, NEWSBY = new Map(), HIST = null, SPORT = '';
const SPORTS_UI = [['soccer', 'Soccer'], ['basketball', 'NBA'], ['football', 'NFL'], ['hockey', 'NHL'], ['baseball', 'MLB'], ['tennis', 'Tennis']];
const sportOf = c => index.leagues.find(l => l.key === c)?.sport;
const compName = c => index.leagues.find(l => l.key === c)?.name || c;
const hm = d => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayTime = d => new Date(d).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const ago = d => { if (!d) return ''; const h = (Date.now() - new Date(d)) / 3600000; return h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`; };
const initials = n => String(n).split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const badge = (url, name) => (url ? `<img class="logo" src="${esc(url)}" alt="" loading="lazy">` : `<span class="ini">${esc(initials(name))}</span>`);
const stCls = s => (/out|injur|suspend|reserve/i.test(s) ? 'out' : /question|doubt|day|probable|game time/i.test(s) ? 'q' : 'ok');
// What to say when a side has nobody listed: soccer feeds carry no injury report, only line-ups.
const noneTxt = (sport, lu) => (lu ? 'No absences listed' : sport === 'soccer' ? 'No injury report in the feed; line-ups arrive about an hour before kick-off' : 'No injuries reported');
const emptyBox = (t, x) => `<div class="card empty"><b>${esc(t)}</b>${esc(x)}</div>`;
const dayKey = d => new Date(d).toDateString();
// Per-match state. avail: teamId -> playerId -> 0..1. mine: what the user changed by hand.
let S = null;
const LEAGUES = new Map(); // league files already loaded on this visit

// ---------- Saved matches: every match you open is kept on this device ----------
// The checked details (odds, injuries, line-ups) and your own changes (odds you typed, lines, who
// is in or out, the starter, best of) come straight back when you open the match again.
const SAVE_KEY = 'match-analyzer-saved-v1';
let SAVED = (() => { try { return JSON.parse(localStorage.getItem(SAVE_KEY)) || {}; } catch { return {}; } })();
const matchKey = (c, h, a) => `${c}|${h}|${a}`;
const newMine = () => ({ odds: {}, lines: {}, avail: {}, goalie: {}, bestOf: null });
// How long checked details count as current: an hour while the match is more than a day away
// (little changes), 15 minutes nearer the time (line-ups and prices move).
const freshFor = fx => (fx && new Date(fx.d) - Date.now() > DAY ? 3600000 : 900000);
function saveMatch() {
  if (!S || !L) return;
  SAVED[matchKey(L.key, S.homeId, S.awayId)] = { opened: Date.now(), d: S.fixture?.d || null, live: S.live, liveAt: S.liveAt, mine: S.mine };
  const cut = Date.now() - DAY; // forget matches that started more than a day ago; keep the latest 60
  SAVED = Object.fromEntries(Object.entries(SAVED).filter(([, r]) => !r.d || new Date(r.d) > cut).sort((x, y) => y[1].opened - x[1].opened).slice(0, 60));
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(SAVED)); } catch { /* storage full or blocked: the app still works, it just doesn't remember */ }
  renderSaved();
}
let saveTimer = null;
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveMatch, 400); };
function renderSaved() {
  const box = $('#saved'); if (!box) return;
  const list = FX.filter(f => SAVED[matchKey(f.c, f.h, f.a)]).sort((a, b) => new Date(a.d) - new Date(b.d)).slice(0, 12);
  box.innerHTML = list.length ? `<div class="comp" style="margin-top:6px"><i style="background:var(--warn)"></i>Your matches <span style="text-transform:none;letter-spacing:0;font-weight:500">(saved on this device)</span></div><div class="days saved">${list.map((f, i) => `<button data-i="${i}">${esc(f.hn)} v ${esc(f.an)}<span class="muted">${esc(new Date(f.d).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}</span></button>`).join('')}</div>` : '';
  box.querySelectorAll('button').forEach(b => b.addEventListener('click', () => openFixture(list[+b.dataset.i])));
}

// Accepts decimal odds (2.10) or American odds (+110 / -150).
function parseOdds(s) {
  s = String(s).trim(); if (!s) return null;
  const n = parseFloat(s); if (!Number.isFinite(n)) return null;
  if (/^[+-]/.test(s) || Math.abs(n) >= 100) return n > 0 ? 1 + n / 100 : n < 0 ? 1 + 100 / -n : null;
  return n > 1 ? n : null;
}

// ---------- Dark and light mode ----------
// The choice ('dark', 'light' or 'auto' = same as the phone) is kept on this device. The page's
// head applies it before drawing; this keeps it current and runs the switch.
const THEME_KEY = 'match-analyzer-theme', SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>', MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
const lightMQ = window.matchMedia ? matchMedia('(prefers-color-scheme: light)') : { matches: false };
const themePref = () => { try { return localStorage.getItem(THEME_KEY) || 'dark'; } catch { return 'dark'; } };
function applyTheme() {
  const p = themePref(), light = p === 'light' || (p === 'auto' && lightMQ.matches);
  document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
  document.querySelector('meta[name=theme-color]').content = light ? '#eef2f8' : '#070b14';
  document.querySelector('meta[name=apple-mobile-web-app-status-bar-style]').content = light ? 'default' : 'black-translucent';
  const b = $('#theme');
  if (b) { const t = light ? 'Switch to dark mode' : 'Switch to light mode'; b.innerHTML = light ? MOON : SUN; b.title = t; b.setAttribute('aria-label', t); }
}
function setTheme(p) { try { localStorage.setItem(THEME_KEY, p); } catch { /* storage blocked: applies until the page is closed */ } applyTheme(); }
// 'Same as phone' follows a change of the phone's setting: when the phone says so, and in any case when
// the app is opened again (some phones don't announce the change to an open page).
const followPhone = () => { if (themePref() === 'auto') applyTheme(); };
if (lightMQ.addEventListener) lightMQ.addEventListener('change', followPhone); else lightMQ.addListener?.(followPhone);
document.addEventListener('visibilitychange', () => { if (!document.hidden) followPhone(); });
window.addEventListener('focus', followPhone);

// Loads the data files (bust: skip the browser's copy, for the refresh button).
async function loadData(bust = '') {
  index = await getJSON('data/index.json' + bust);
  Model.applyParams(index.params);
  [FX, NEWS] = await Promise.all([getJSON('data/fixtures.json' + bust).catch(() => []), getJSON('data/news.json' + bust).catch(() => ({ matches: [] }))]);
  FX = FX.filter(f => new Date(f.d) > Date.now() - 3 * 3600000);
  NEWSBY = new Map(NEWS.matches.map(m => [`${m.c}:${m.id}`, m]));
  const age = (Date.now() - new Date(index.generated)) / 3600000, upd = $('#updated');
  upd.innerHTML = age > 3 ? `Data ${Math.round(age)} h old` : `<span class="hide-xs">Updated </span>${esc(hm(index.generated))}`;
  upd.title = 'Team data updated ' + dayTime(index.generated) + (age > 3 ? ': may be out of date' : '');
  upd.classList.toggle('stale', age > 3);
  const u2 = $('#upd2'); // the same on the Matches page, where small phones show it
  u2.textContent = age > 3 ? `Data ${Math.round(age)} hours old: the 15-minute timer may have stopped` : `Updated ${hm(index.generated)}`;
  u2.classList.toggle('stale', age > 3);
}
// One competition's data file, kept for 15 minutes on this visit.
async function leagueData(key, bust = '') {
  const hit = LEAGUES.get(key);
  if (hit && !bust && Date.now() - hit.at < 900000) return hit.data;
  const data = await getJSON(`data/${key}.json${bust}`); LEAGUES.set(key, { data, at: Date.now() }); return data;
}
// Refresh: newest data files, and the open match's odds, injuries and line-ups checked again.
async function refresh() {
  const b = $('#refresh'); if (b.classList.contains('spin')) return;
  b.classList.add('spin');
  try {
    const bust = '?r=' + Date.now();
    await loadData(bust); LEAGUES.clear(); HIST = null; renderHistory.bust = bust;
    renderFixtures(); renderSaved();
    if (CUR === 'match' && S && L) {
      const k = L.key, h = S.homeId, a = S.awayId;
      L = await leagueData(k, bust); teamMap = new Map(L.teams.map(t => [t.id, t]));
      $('#league').value = k; $('#home').innerHTML = $('#away').innerHTML = L.teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
      $('#home').value = h; $('#away').value = a; await startMatch(true);
    }
    if (CUR === 'news') renderNews();
    if (CUR === 'history') await renderHistory();
    toast('Up to date');
  } catch (e) { toast('Could not refresh: ' + e.message); }
  finally { b.classList.remove('spin'); }
}
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2200); }

async function init() {
  await loadData();
  const grp = (label, f) => { const o = index.leagues.filter(f).map(l => `<option value="${esc(l.key)}">${esc(l.name)}</option>`).join(''); return o ? `<optgroup label="${label}">${o}</optgroup>` : ''; };
  const groups = () => grp('Soccer leagues', l => l.sport === 'soccer' && !l.cup) + grp('Soccer cups', l => l.cup) + grp('Basketball, American football, hockey, baseball, tennis', l => l.sport !== 'soccer');
  $('#league').innerHTML = groups();
  const have = new Set(FX.map(f => f.c));
  const fillComps = () => { const ok = l => have.has(l.key) && (!SPORT || l.sport === SPORT); $('#fcomp').innerHTML = `<option value="">${SPORT ? 'All ' + SPORTS_UI.find(x => x[0] === SPORT)[1] + ' competitions' : 'All competitions'}</option>` + grp('Soccer leagues', l => l.sport === 'soccer' && !l.cup && ok(l)) + grp('Soccer cups', l => l.cup && ok(l)) + grp('Basketball, American football, hockey, baseball, tennis', l => l.sport !== 'soccer' && ok(l)); };
  const sports = SPORTS_UI.filter(([k]) => FX.some(f => sportOf(f.c) === k));
  $('#sports').innerHTML = `<button data-s="" class="on">All</button>` + sports.map(([k, n]) => `<button data-s="${k}">${n}</button>`).join('');
  $('#sports').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { SPORT = b.dataset.s; $('#sports').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); fillComps(); fxDay = null; renderFixtures(); }));
  fillComps();
  $('#fcomp').addEventListener('change', () => { fxDay = null; renderFixtures(); });
  renderFixtures(); renderSaved();
  $('#league').addEventListener('change', loadLeague);
  $('#go').addEventListener('click', () => { NAV = []; NAVI = -1; showView('match', true); navBar(); startMatch(); });
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => showView(b.dataset.view, true)));
  $('#back').addEventListener('click', () => (history.state?.v === 'match' && history.length > 1 ? history.back() : showView('matches', true)));
  $('#prev').addEventListener('click', () => step(-1)); $('#next').addEventListener('click', () => step(1));
  bindSwipe();
  $('#refresh').addEventListener('click', refresh);
  applyTheme();
  $('#theme').addEventListener('click', () => setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light'));
  history.replaceState({ v: 'matches' }, '');
  window.addEventListener('popstate', e => showView(e.state?.v || 'matches', false));
  await loadLeague();
}

async function loadLeague() {
  const key = $('#league').value;
  $('#out').innerHTML = '';
  const data = await leagueData(key);
  if (key !== $('#league').value) return;
  L = data; teamMap = new Map(L.teams.map(t => [t.id, t]));
  const opts = L.teams.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  $('#home').innerHTML = opts; $('#away').innerHTML = opts;
  if (L.teams.length > 1) $('#away').selectedIndex = 1;
}

// ---------- Fixture list: every competition, by day ----------
function renderFixtures() {
  const comp = $('#fcomp').value, list = FX.filter(f => (!comp || f.c === comp) && (!SPORT || sportOf(f.c) === SPORT));
  const days = [...new Set(list.map(f => dayKey(f.d)))].slice(0, comp ? 12 : 8);
  if (!days.includes(fxDay)) fxDay = days[0] || null;
  const today = dayKey(Date.now()), tomorrow = dayKey(Date.now() + DAY);
  $('#days').innerHTML = days.map(d => `<button data-day="${esc(d)}" class="${d === fxDay ? 'on' : ''}">${d === today ? 'Today' : d === tomorrow ? 'Tomorrow' : esc(new Date(d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }))}</button>`).join('');
  document.querySelectorAll('#days button').forEach(b => b.addEventListener('click', () => { fxDay = b.dataset.day; renderFixtures(); }));
  const box = $('#fxlist'); box.innerHTML = '';
  if (!days.length) { box.innerHTML = emptyBox('No fixtures listed', 'Nothing in the coming days for this choice. Use "Any two teams" below.'); return; }
  for (const l of index.leagues) {
    const rows = list.filter(f => f.c === l.key && dayKey(f.d) === fxDay); if (!rows.length) continue;
    const hd = document.createElement('div'); hd.className = 'comp'; hd.innerHTML = `<i style="background:${SPORT_DOT[l.sport] || 'var(--home)'}"></i>${esc(l.name)}`; box.appendChild(hd);
    for (const f of rows) { const b = fxRow(f); b.addEventListener('click', () => openFixture(f)); box.appendChild(b); }
  }
}
const SPORT_DOT = { soccer: 'var(--home)', basketball: '#fb923c', football: '#a78bfa', hockey: 'var(--away)', baseball: '#f472b6', tennis: '#facc15' };
// One fixture row: badges, both names, and (for matches in the next 24 hours) the model's chances,
// the draw, key players out and whether line-ups are in.
function fxRow(f) {
  const nw = NEWSBY.get(`${f.c}:${f.id}`), b = document.createElement('button'); b.className = 'fxr';
  const p = nw?.p, cls = k => (p ? (nw.pk === k ? 'fav' : 'dog') : '');
  let meta = '';
  if (p) {
    const outs = [...nw.home.inj, ...nw.away.inj].filter(i => stCls(i.s) === 'out' && (i.imp ?? 0) >= 0.05).length;
    meta = `<div class="meta"><div class="lbar"><i class="h" style="width:${p.h * 100}%"></i>${p.d != null ? `<i class="d" style="width:${p.d * 100}%"></i>` : ''}<i class="a" style="width:${p.a * 100}%"></i></div>${p.d != null ? `<span class="badge n">Draw ${pct(p.d)}</span>` : ''}${outs ? `<span class="badge">${outs} key out</span>` : ''}${nw.home.lu || nw.away.lu ? '<span class="badge ok">Line-ups in</span>' : ''}</div>`;
  }
  const pc = k => (p ? `<span class="pc ${nw.pk === k ? 'hi' : ''}">${pct(p[k])}</span>` : '<span></span>');
  b.innerHTML = `<time>${esc(hm(f.d))}</time><div class="tm ${cls('h')}">${badge(f.hl, f.hn)}<span>${esc(f.hn)}</span></div>${pc('h')}<div class="tm ${cls('a')}">${badge(f.al, f.an)}<span>${esc(f.an)}</span></div>${pc('a')}${meta}`;
  return b;
}

// ---------- Views: Matches, one match, Team news, History ----------
let CUR = 'matches', listY = 0, NAV = [], NAVI = -1;
function showView(v, push) {
  if (CUR === 'matches' && v !== 'matches') listY = window.scrollY;
  document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'v-' + v));
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === (v === 'match' ? 'matches' : v)));
  const was = CUR; CUR = v;
  if (push && !(v === 'match' && was === 'match')) history.pushState({ v }, '');
  if (v === 'matches') requestAnimationFrame(() => window.scrollTo(0, listY)); else window.scrollTo(0, 0);
  if (v === 'news') renderNews();
  if (v === 'history') renderHistory();
  if (v === 'ask') window.Ask?.shown();
}
// The bar above a match: back, which match this is in its competition, previous and next.
function navBar() {
  const f = NAV[NAVI], on = NAVI >= 0;
  $('#prev').style.display = $('#next').style.display = on ? '' : 'none';
  $('#prev').disabled = !on || NAVI === 0; $('#next').disabled = !on || NAVI >= NAV.length - 1;
  $('#mpos').innerHTML = on ? `<b>${esc(compName(f.c))}</b> · ${NAVI + 1} of ${NAV.length}` : `<b>${esc(L?.name || '')}</b>`;
}
function step(d) { const j = NAVI + d; if (NAVI >= 0 && NAV[j]) openFixture(NAV[j], d); }
// Swipe left for the next match, right for the previous one (not while scrolling a table sideways).
function bindSwipe() {
  let t0 = null; const v = $('#v-match');
  v.addEventListener('touchstart', e => { const t = e.touches[0]; t0 = e.touches.length > 1 || e.target.closest('.scroll, input, select, .seg, .chiprow, .days') ? null : { x: t.clientX, y: t.clientY, at: Date.now() }; }, { passive: true });
  v.addEventListener('touchend', e => { if (!t0) return; const t = e.changedTouches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y; if (Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy) && Date.now() - t0.at < 900) step(dx < 0 ? 1 : -1); t0 = null; }, { passive: true });
  document.addEventListener('keydown', e => { if (CUR !== 'match' || e.target.closest('input, select, textarea')) return; if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); });
}

// dir: 1 or -1 when moving to the next or previous match (swipe or arrows).
async function openFixture(f, dir) {
  NAV = FX.filter(x => x.c === f.c); NAVI = NAV.findIndex(x => x.id === f.id && x.h === f.h);
  if (NAVI < 0) { NAV = []; NAVI = -1; }
  showView('match', !dir); navBar();
  const out = $('#out'); out.innerHTML = '<div class="card muted">Loading…</div>';
  out.classList.remove('slide-l', 'slide-r'); if (dir) { void out.offsetWidth; out.classList.add(dir > 0 ? 'slide-l' : 'slide-r'); }
  try {
    if (!L || L.key !== f.c) { $('#league').value = f.c; await loadLeague(); }
    if (!teamMap.has(f.h) || !teamMap.has(f.a)) throw new Error('This match is not in the data yet. It will appear after the next data refresh.');
    $('#home').value = f.h; $('#away').value = f.a; $('#neutral').checked = !!f.n;
    await startMatch();
  } catch (e) { $('#out').innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}

// ---------- Live data for one match: bookmaker lines, injuries, announced line-ups ----------
async function fetchLive(eventId) {
  return Model.parseLive(await getJSON(`${FEED}${L.sport}/${L.key}/summary?event=${eventId}`), L);
}

// force: check the odds, injuries and line-ups again even if the saved ones are recent.
async function startMatch(force) {
  const homeId = $('#home').value, awayId = $('#away').value;
  const tennis = L.sport === 'tennis';
  if (!homeId || homeId === awayId) { $('#out').innerHTML = `<div class="card err">Pick two different ${tennis ? 'players' : 'teams'}.</div>`; return; }
  const H = teamMap.get(homeId), A = teamMap.get(awayId);
  if (tennis ? !H.n || !A.n : !H.gp || !A.gp) { $('#out').innerHTML = `<div class="card err">${tennis ? 'One of these players has no matches on record yet' : 'One of these teams has not played a game this season yet'}, so there is nothing to model.</div>`; return; }
  const soon = d => new Date(d) - Date.now() < 10 * DAY;
  const fx = L.fixtures.find(f => f.h === homeId && f.a === awayId) || (tennis && L.fixtures.find(f => f.h === awayId && f.a === homeId)) || (H.next || []).filter(n => n.o === awayId).map(n => ({ id: n.id, d: n.d, h: n.ha === 'h' ? homeId : awayId }))[0] || null;
  const rec = SAVED[matchKey(L.key, homeId, awayId)];
  S = { homeId, awayId, neutral: $('#neutral').checked, fixture: fx, soon: !!fx && soon(fx.d), live: null, liveAt: null, fromSave: false, checkErr: null, liveErr: null, priceNote: null, open: { Main: true }, mine: rec?.mine ? JSON.parse(JSON.stringify(rec.mine)) : newMine() };
  if (S.soon && !tennis) {
    if (!force && rec?.live && Date.now() - rec.liveAt < freshFor(fx)) { S.live = rec.live; S.liveAt = rec.liveAt; S.fromSave = true; }
    else {
      $('#go').disabled = true;
      $('#out').innerHTML = '<div class="card muted">Checking bookmaker lines, injuries and line-ups…</div>';
      try { S.live = await fetchLive(fx.id); S.liveAt = Date.now(); }
      catch (e) { if (rec?.live) { S.live = rec.live; S.liveAt = rec.liveAt; S.fromSave = true; S.checkErr = e.message; } else S.liveErr = e.message; }
    }
  }
  $('#go').disabled = false;
  if (S.homeId !== $('#home').value || S.awayId !== $('#away').value) return;

  // Prices, lines, who is available and the likely starters: from the feed, the same way the pick history records them.
  Object.assign(S, Model.matchSetup(L, H, A, fx, S.live));
  if (tennis && fx?.odds) {
    S.priceNote = `Match-winner prices are the middle price of ${fx.odds.n} bookmaker${fx.odds.n > 1 ? 's' : ''} (via Prop-Line)${L.pricesAt ? ', as of ' + new Date(L.pricesAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}; overwrite with your bookmaker's prices.`;
  }
  // Your own changes from last time win over the feed's.
  const mine = S.mine;
  if (mine.bestOf) S.bestOf = mine.bestOf;
  Object.assign(S.lines, mine.lines);
  for (const [k, v] of Object.entries(mine.odds)) if (v == null) delete S.odds[k]; else S.odds[k] = v;
  for (const [t, ps] of Object.entries(mine.avail)) if (S.avail[t]) for (const [p, v] of Object.entries(ps)) { S.avail[t][p] = v; S.note[t][p] = 'Set by you'; }
  for (const [t, g] of Object.entries(mine.goalie)) if (S.avail[t]) S.goalie[t] = g;
  compute();
}
const hasMine = m => Object.values(m.odds).some(v => v != null) || Object.keys(m.lines).length > 0 || Object.values(m.avail).some(o => Object.keys(o).length) || Object.keys(m.goalie).length > 0 || !!m.bestOf;

function compute() {
  const H = teamMap.get(S.homeId), A = teamMap.get(S.awayId);
  const matchDate = S.soon ? new Date(S.fixture.d) : new Date();
  S.r = Model.analyse(L, teamMap, H, A, S, { neutral: S.neutral, matchDate, soon: S.soon });
  render();
}

// ---------- Plain-language read ----------
function reasons() {
  const { H, A, dH, dA, m, avail } = S.r, soccer = L.sport === 'soccer', cfg = Model.SPORTS[L.sport];
  const d = L.type === 'poisson' ? 2 : 1, f = x => x.toFixed(d), unit = L.unit;
  const rec = t => (soccer ? `${t.w}W ${t.d}D ${t.l}L` : `${t.w}-${t.l}`);
  const out = [];
  const verdict = () => { const sides = [[m.pHome, `${H.name} win`], [m.pAway, `${A.name} win`]]; if (m.pDraw !== null) sides.push([m.pDraw, 'draw']); sides.sort((a, b) => b[0] - a[0]); const gap = sides[0][0] - sides[1][0];
    return gap < 0.04 ? `Too close to call: ${sides[0][1]} ${pct(sides[0][0])} vs ${sides[1][1]} ${pct(sides[1][0])}.` : `Model lean: ${sides[0][1]} at ${pct(sides[0][0])} (${gap > 0.25 ? 'clear' : gap > 0.1 ? 'moderate' : 'slight'} favourite).`; };
  if (L.sport === 'tennis') {
    out.push(`Ratings: ${H.name} ${H.elo} (no. ${H.pos} in this list), ${A.name} ${A.elo} (no. ${A.pos}). Ratings move after every match, more for a surprise result.`);
    out.push(`Last 12 months: ${H.name} ${H.w}-${H.l}, ${A.name} ${A.w}-${A.l}.`);
    const last = (t, d) => { const r = d.recent; return `${t.name} ${r.w}-${r.l}`; };
    out.push(`Last ${L.recentN} matches: ${last(H, dH)}; ${last(A, dA)}.`);
    const hh = S.fixture?.h2h; if (hh && hh[0] + hh[1] > 0) { const flip = S.fixture.h !== H.id; out.push(`Head to head since ${new Date().getFullYear() - 2}: ${H.name} ${flip ? hh[1] : hh[0]}, ${A.name} ${flip ? hh[0] : hh[1]}.`); }
    out.push(`Best of ${m.bestOf} sets: ${H.name} has a ${pct(m.pSet)} chance in any one set, and the match is expected to last about ${m.expGames.toFixed(1)} games.`);
    if (Math.min(H.n, A.n) < 20) out.push(`Small sample: one player has only ${Math.min(H.n, A.n)} matches on record, so the rating is rough.`);
    return { lean: verdict(), points: out };
  }
  out.push(`Season scoring: ${H.name} average ${f(dH.perFor)} ${unit} for and ${f(dH.perAgainst)} against per game; ${A.name} average ${f(dA.perFor)} for and ${f(dA.perAgainst)} against.`);
  const rh = dH.recent, ra = dA.recent;
  if (rh.n && ra.n) out.push(`Recent form (last ${L.recentN}): ${H.name} ${rec(rh)}, scoring ${f(rh.gf / rh.n)} and conceding ${f(rh.ga / rh.n)} a game. ${A.name} ${rec(ra)}, scoring ${f(ra.gf / ra.n)} and conceding ${f(ra.ga / ra.n)}.`);
  if (!S.neutral && dH.homeSplit.n && dA.awaySplit.n) out.push(`Venue: ${H.name} are ${rec(dH.homeSplit)} at home; ${A.name} are ${rec(dA.awaySplit)} away.`);
  if (dH.sos !== null && dA.sos !== null && Math.abs(dH.sos - dA.sos) >= 0.04) {
    const [hard, easy, hs, es] = dH.sos > dA.sos ? [H, A, dH.sos, dA.sos] : [A, H, dA.sos, dH.sos];
    out.push(`Schedule: ${hard.name} have faced the tougher opponents so far (average opponent strength ${pct(hs)} vs ${pct(es)}), so the numbers for ${easy.name} may flatter them slightly.`);
  }
  for (const [t, a] of [[H, avail.home], [A, avail.away]]) {
    if (!t.profile) continue;
    const outs = t.profile.players.filter(p => (S.avail[t.id][p.id] ?? 1) < 0.5).slice(0, 5).map(p => p.name);
    const doubts = t.profile.players.filter(p => { const v = S.avail[t.id][p.id] ?? 1; return v >= 0.5 && v < 1; }).slice(0, 4).map(p => p.name);
    if (L.sport === 'football') {
      const qb = t.profile.players[0], v = qb ? S.avail[t.id][qb.id] ?? 1 : 1;
      if (v < 1) out.push(`Quarterback: ${qb.name}, who has taken most of ${t.name}'s snaps recently, is ${v < 0.5 ? 'out' : 'doubtful'}.`);
    } else if (a.missing >= 0.03) out.push(`Availability: ${t.name} are missing about ${pct(a.missing)} of their usual output${outs.length ? ` (out: ${outs.join(', ')})` : ''}${doubts.length ? ` (doubtful: ${doubts.join(', ')})` : ''}.`);
    const g = t.profile.goalies?.find(x => x.id === S.goalie[t.id]);
    if (g && Math.abs(a.goalieFactor - 1) >= 0.02) out.push(g.ra9 ? `Starting pitcher: ${g.name} for ${t.name} allows about ${g.ra9.toFixed(2)} runs per nine innings, against ${t.profile.teamRa9.toFixed(2)} for the whole staff.` : `Goalie: ${g.name} (${g.sv.toFixed(3)} save rate) in net for ${t.name}, against a team average of ${t.profile.teamSv.toFixed(3)}.`);
  }
  const b2b = [[H, dH], [A, dA]].filter(x => x[1].b2b).map(x => x[0].name);
  if (b2b.length === 1) out.push(`Rest: ${b2b[0]} are playing on back-to-back days.`);
  else if (dH.restDays !== null && dA.restDays !== null && S.soon && Math.abs(dH.restDays - dA.restDays) >= 3) { const [fr, ti, a, b] = dH.restDays > dA.restDays ? [H, A, dH.restDays, dA.restDays] : [A, H, dA.restDays, dH.restDays]; out.push(`Rest: ${fr.name} have had ${a} days since their last game against ${b} for ${ti.name}.`); }
  if (Math.abs(m.expHome - m.base.home) + Math.abs(m.expAway - m.base.away) >= (L.type === 'poisson' ? 0.04 : 0.4)) out.push(`Availability and rest move the expected score from ${f(m.base.home)}–${f(m.base.away)} to ${f(m.expHome)}–${f(m.expAway)}.`);
  const h2h = H.played.filter(g => g.o === A.id);
  if (h2h.length) out.push(`This season's meetings: ${h2h.map(g => `${H.name} ${g.gf}-${g.ga} ${A.name} (${g.ha === 'h' ? 'home' : 'away'})`).join('; ')}.`);
  if (L.cup && H.lg !== A.lg) out.push(`Different leagues: ${H.name} are rated from ${H.lgName}, ${A.name} from ${A.lgName}; the gap between the leagues is measured from past meetings between their clubs.`);
  const sl = Model.STATS[L.sport].filter(d => m.stats?.[d[0]]).map(d => { const x = m.stats[d[0]], dd = x.total > 40 ? 0 : 1; return `${d[1]} ${x.home.toFixed(dd)} v ${x.away.toFixed(dd)}`; });
  if (sl.length) out.push(`Expected team numbers (${H.name} v ${A.name}): ${sl.join('; ')}.`);
  const minGp = Math.min(H.gp, A.gp);
  if (minGp < cfg.minGames * 1.5) out.push(`Small sample: only ${minGp} games played by one side, so the ratings lean heavily on the league average.`);

  const sides = [[m.pHome, `${H.name} win`], [m.pAway, `${A.name} win`]]; if (m.pDraw !== null) sides.push([m.pDraw, 'draw']);
  sides.sort((a, b) => b[0] - a[0]);
  const gap = sides[0][0] - sides[1][0];
  const lean = gap < 0.04 ? `Too close to call: ${sides[0][1]} ${pct(sides[0][0])} vs ${sides[1][1]} ${pct(sides[1][0])}.` : `Model lean: ${sides[0][1]} at ${pct(sides[0][0])} (${gap > 0.25 ? 'clear' : gap > 0.1 ? 'moderate' : 'slight'} favourite).`;
  return { lean, points: out };
}

// ---------- Rendering ----------
const CATS = [
  ['Correct score', /^Correct score/], ['Halves and periods', /^1st /],
  ['Main', /^(Match result|Moneyline|Double chance|Draw no bet|Point spread|Total (goals|points|runs)$|Regulation|Result after|Run line|Both teams)/],
  ['More options', /./],
];
const catOf = g => S.r.m.groups[g].cat || CATS.find(c => c[1].test(g))[0];
const CAT_ORDER = ['Main', 'More options', 'Halves and periods', 'Sets', 'Games', 'Correct score', 'Corners', 'Bookings', 'Shots', 'Fouls, offsides, tackles, saves', 'Team stats'];
const family = g => { const { H, A } = S.r; for (const t of [H, A]) if (g.startsWith(t.name + ' ')) return 'Team ' + g.slice(t.name.length + 1); return g; };

function render() {
  const { H, A, dH, dA, m } = S.r, soccer = L.sport === 'soccer', tennis = L.sport === 'tennis', track = index.track?.[L.key];
  const dp = L.type === 'normal' ? 1 : 2, f = (x, n = dp) => (x == null ? '–' : x.toFixed(n));
  const logo = t => (t.logo ? `<img src="${esc(t.logo)}" alt="">` : '');
  const rec = t => (tennis ? `rating ${t.elo} · ${t.w}-${t.l} in 12 months` : soccer ? `${t.w}W ${t.t}D ${t.l}L` : t.otl ? `${t.w}-${t.l}-${t.otl}` : `${t.w}-${t.l}`);
  const venue = side => (tennis ? '' : ` · ${S.neutral ? 'neutral' : side}`);
  const read = reasons();
  const when = S.fixture ? new Date(S.fixture.d).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : null;
  const scrollY = window.scrollY;
  document.querySelectorAll('#out details[data-cat]').forEach(d => { S.open[d.dataset.cat] = d.open; });
  let html = '';

  html += `${NAVI >= 0 && NAV.length > 1 ? '<div class="swipehint">Swipe left or right for the next match</div>' : ''}<div class="card hero"><div class="kick">${esc(L.name)}${S.fixture ? ' · ' + esc(dayTime(S.fixture.d)) : ' · hypothetical match'}</div><div class="head">
      <div class="team">${logo(H)}<div><div class="nm">${esc(H.name)}</div><div class="rc">${esc(rec(H) + venue('home'))}</div></div></div>
      <div class="xscore"><div class="l">${tennis ? 'Expected sets' : 'Expected score'}</div><div class="n">${f(m.expHome)} – ${f(m.expAway)}</div></div>
      <div class="team r">${logo(A)}<div><div class="nm">${esc(A.name)}</div><div class="rc">${esc(rec(A) + venue('away'))}</div></div></div>
    </div>
    <div class="blab">Model</div>
    <div class="pbar"><div class="h" style="width:${m.pHome * 100}%">${pct(m.pHome)}</div>${m.pDraw != null ? `<div class="d" style="width:${m.pDraw * 100}%">${pct(m.pDraw)}</div>` : ''}<div class="a" style="width:${m.pAway * 100}%">${pct(m.pAway)}</div></div>
    <div id="bkbar"></div>
    <div class="plegend"><span>${esc(H.name)} win</span>${m.pDraw != null ? '<span>Draw</span>' : ''}<span>${esc(A.name)} win</span></div>
    <div id="bkhint"></div>
    <div class="lean">${esc(read.lean)}</div>
    <p class="note" style="margin:10px 0 0">${when ? `Next meeting: ${esc(when)}${S.fixture.t ? ` (${esc(S.fixture.t)}${S.fixture.rd ? ', ' + esc(S.fixture.rd) : ''})` : ''}.` : 'No upcoming meeting found in the schedule; treating this as a hypothetical match.'}
      ${tennis ? `<label class="ln" style="margin-left:0">Format <select data-bo><option value="3" ${S.bestOf === 3 ? 'selected' : ''}>Best of 3 sets</option><option value="5" ${S.bestOf === 5 ? 'selected' : ''}>Best of 5 sets</option></select></label>` : ''}
      ${S.fixture && S.fixture.h !== H.id && !tennis ? ` Note: the schedule lists ${esc(A.name)} as the home side.` : ''}
      ${S.liveErr ? ' Live lines and injuries could not be loaded, so none are applied.' : ''}</p>
    ${savedNote()}
    ${S.fixture && FX.some(x => x.c === L.key && x.id === S.fixture.id) ? `<button class="askbtn" data-askai>✦ Ask AI about this match</button>` : ''}</div>`;

  // Picks: the most likely outcome in every market, most confident first
  const byGroup = {};
  for (const k of m.markets) (byGroup[k.group] ||= []).push(k);
  for (const rows of Object.values(byGroup)) if (m.groups[rows[0].group].pick) rows.reduce((b, r) => (r.prob > b.prob ? r : b)).isPick = true;
  const top = Model.topPicks(m).map(p => ({ ...p, fam: track?.families[p.prop ? `Player: ${p.prop.stat}` : family(p.g)] }));
  html += `<div class="card"><h2>Model's most confident picks</h2>
    ${top.length ? `<div class="picks">${top.map(p => `<div class="pk"><div><b>${esc(p.label)}</b><span class="muted"> · ${esc(p.g)}</span></div><div class="pp">${pct(p.prob)}${p.fam ? `<small>picks in this market were right ${pct(p.fam.hit)} this season</small>` : ''}</div></div>`).join('')}</div>` : '<span class="muted">Nothing above 55%: the model has no strong view on this match.</span>'}
    <p class="note" style="margin:10px 0 0">A pick is the outcome the model rates most likely in each market, not a guarantee. Every market below has its own pick marked.</p></div>`;

  html += `<div class="card"><h2>What the numbers say</h2><ul class="pts">${read.points.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>`;
  html += newsCard();

  // Availability
  const availCard = t => {
    const prof = t.profile, a = S.r.avail[t === H ? 'home' : 'away'];
    if (!prof) return `<div class="card" style="margin:0"><h2>${esc(t.name)}: availability</h2><span class="muted">Not enough recent games with player records.</span></div>`;
    const lineup = S.live?.lineup[t.id], sp = Model.SPORTS[L.sport], noEffect = !sp.injuryK && !sp.injuryPts;
    const rows = prof.players.slice(0, L.sport === 'football' ? 2 : 14).map(p => {
      const v = S.avail[t.id][p.id] ?? 1, st = v >= 0.75 ? 1 : v > 0.1 ? 0.5 : 0, note = S.note[t.id][p.id];
      const btn = (val, txt) => `<button class="${st === val ? 'on s' + val * 2 : ''}" data-team="${esc(t.id)}" data-pid="${esc(p.id)}" data-v="${val}">${txt}</button>`;
      return `<div class="pl"><div class="pn">${esc(p.name)} <span class="muted">${esc(p.pos)} · ${pct(p.importance)}</span>${note ? `<small>${esc(note)}</small>` : ''}</div><div class="seg">${btn(1, 'In')}${btn(0.5, '?')}${btn(0, 'Out')}</div></div>`;
    }).join('');
    const gs = prof.goalies?.length ? `<label style="margin-top:10px">${sp.labels?.starter || 'Starting goalie'}${S.live?.probable?.[t.id] === S.goalie[t.id] ? ' (announced)' : ''}</label><select data-goalie="${esc(t.id)}">${prof.goalies.map(g => `<option value="${esc(g.id)}" ${g.id === S.goalie[t.id] ? 'selected' : ''}>${esc(g.name)} · ${g.ra9 ? `${g.ra9.toFixed(2)} runs per 9 innings · ${g.starts} start${g.starts === 1 ? '' : 's'}` : `${g.sv.toFixed(3)} save rate · ${pct(g.share)} of recent minutes`}</option>`).join('')}</select>` : '';
    return `<div class="card" style="margin:0"><h2>${esc(t.name)}: availability</h2>
      <p class="note" style="margin:-4px 0 8px">Missing <b>${pct(a.missing)}</b> of usual output. ${lineup ? 'Line-up announced.' : S.live?.injuries[t.id] ? 'From the injury report.' : soccer ? 'No line-up announced yet: mark anyone who is out.' : 'No injury report: mark anyone who is out.'}${noEffect ? (L.sport === 'baseball' ? ' Batter absences showed no measurable effect on results last season, so here only the starting pitcher changes the numbers.' : ' Skater absences showed no measurable effect on results last season, so here only the goalie changes the numbers.') : ''}</p>${rows}${gs}</div>`;
  };
  if (!tennis) html += `<div class="two" style="margin-bottom:16px">${availCard(H)}${availCard(A)}</div>`;

  // Markets
  const cats = {};
  for (const [g, rows] of Object.entries(byGroup)) (cats[catOf(g)] ||= []).push([g, rows]);
  let mk = '';
  for (const cat of CAT_ORDER) {
    if (!cats[cat]) continue;
    let rowsHtml = '';
    for (const [g, rows] of cats[cat]) {
      const meta = m.groups[g], fam = meta.pick ? track?.families[family(g)] : null;
      rowsHtml += `<tr class="grp"><td colspan="6">${esc(g)}${meta.lineKey ? `<label class="ln">Line <input type="number" step="0.5" data-line="${esc(meta.lineKey)}" data-group="${esc(g)}" value="${meta.line}"></label>` : ''}${fam ? `<span class="fam">picks right ${pct(fam.hit)} of ${fam.n}</span>` : ''}</td></tr>`;
      for (const k of rows) rowsHtml += `<tr data-key="${esc(k.key)}" data-prob="${k.prob}" data-group="${esc(g)}"><td>${esc(k.label)}${k.isPick ? '<span class="tag pick">PICK</span>' : ''}</td>
        <td>${pct(k.prob, 1)}<span class="mini hide-s"><i style="width:${k.prob * 100}%"></i></span></td><td class="hide-s">${k.fair ? (k.fair > 99 ? '99+' : k.fair.toFixed(2)) : '–'}</td>
        <td><input class="odds" type="text" inputmode="decimal" placeholder="odds" value="${S.odds[k.key] ?? ''}" aria-label="Bookmaker odds for ${esc(k.label)}"></td><td class="imp">–</td><td class="edge flat">–</td></tr>`;
    }
    mk += `<details data-cat="${esc(cat)}" ${S.open[cat] ? 'open' : ''}><summary>${esc(cat)} <span class="muted">${cats[cat].length} market${cats[cat].length > 1 ? 's' : ''}</span></summary>
      <div class="scroll"><table class="mk"><thead><tr><th>Outcome</th><th>Model</th><th class="hide-s">Fair odds</th><th>Odds</th><th><span class="hide-s">Bookmaker</span><span class="show-s">Bookie</span></th><th>Edge</th></tr></thead><tbody>${rowsHtml}</tbody></table></div></details>`;
  }
  if (m.props?.length) {
    const prow = p => { const over = p.pOver >= p.pUnder; return `<tr data-prop="${esc(p.key)}"><td>${esc(p.player)} <span class="muted">${esc(p.stat.replace(/ \(.*/, ""))}</span></td><td>${p.mean.toFixed(p.mean < 10 ? 2 : 1)}</td>
      <td><input type="number" step="0.5" data-line="${esc(p.key)}" value="${p.line}" style="width:68px"></td>
      <td data-key="${esc(p.key)}_o" data-prob="${p.pOver}">${pct(p.pOver)}${over ? '<span class="tag pick">PICK</span>' : ''}<br><input class="odds" type="text" inputmode="decimal" placeholder="odds" value="${S.odds[p.key + '_o'] ?? ''}" aria-label="Over odds"><span class="imp"></span><span class="edge flat"></span></td>
      <td data-key="${esc(p.key)}_u" data-prob="${p.pUnder}">${pct(p.pUnder)}${!over ? '<span class="tag pick">PICK</span>' : ''}<br><input class="odds" type="text" inputmode="decimal" placeholder="odds" value="${S.odds[p.key + '_u'] ?? ''}" aria-label="Under odds"><span class="imp"></span><span class="edge flat"></span></td></tr>`; };
    const sec = (t, side) => `<tr class="grp"><td colspan="5">${esc(t.name)}</td></tr>` + m.props.filter(p => p.side === side).map(prow).join('');
    mk += `<details data-cat="Player props" ${S.open['Player props'] ? 'open' : ''}><summary>Player props <span class="muted">${m.props.length} lines</span></summary>
      <p class="note">Projection = the player's average over recent games, scaled to how the team is expected to score. ${soccer ? 'Soccer lines assume the player starts. ' : ''}It does not shift a missing team-mate's share to others.</p>
      <div class="scroll"><table class="mk props"><thead><tr><th>Player</th><th>Proj.</th><th>Line</th><th>Over</th><th>Under</th></tr></thead><tbody>${sec(H, 'home')}${sec(A, 'away')}</tbody></table></div></details>`;
  }
  html += `<div class="card"><h2>All markets: model vs bookmaker</h2>
    <p class="note" style="margin-top:-4px">${S.priceNote ? esc(S.priceNote) : S.live?.provider ? `Main lines prefilled from ${esc(S.live.provider)}; overwrite with your bookmaker's prices.` : 'Type your bookmaker\'s odds (decimal like 2.10, or American like +110) to see where the model disagrees.'} Change any line to match your bookmaker's.<br><b>Bookmaker</b> = the chance in their price with their margin taken out (once every outcome of a market has odds; with only some filled in it still includes the margin and is shown in grey). In testing on past games the bookmaker's chance was closer to what happened than the model's in every sport, so where the two differ a lot, the bookmaker is usually right.</p>
    ${mk}<div class="valuebox" id="value"></div>
    ${track?.winnerHit ? `<div class="track"><b>Track record this season (${esc(L.name)}, ${track.tested} matches replayed):</b> the model picked the winner ${pct(track.winnerHit)} of the time. There is no profit-and-loss record for tennis because no past bookmaker prices are available to replay.</div>` : track && track.games ? `<div class="track"><b>Track record this season (${esc(L.name)}, ${track.games} games replayed):</b> the model picked the right result ${pct(track.modelHit)} of the time; the bookmaker's favourite won ${pct(track.marketHit)}.${track.bets ? ` Betting every spot where the model was at least 5% above the odds returned <b style="color:${track.roi >= 0 ? 'var(--good)' : 'var(--bad)'}">${track.roi >= 0 ? '+' : ''}${(track.roi * 100).toFixed(1)}%</b> per unit staked over ${track.bets} bets.` : ''}${track.games < 60 ? ' That is a small sample, so read it loosely.' : ''}</div>` : '<div class="track">Too few games in this competition to replay yet, so there is no track record for these picks.</div>'}
  </div>`;

  // Comparison
  const cmp = (label, hv, av, better) => { const hw = better && better(hv, av), aw = better && better(av, hv), show = v => (typeof v === 'number' ? f(v) : esc(v ?? '–')); return `<tr><td class="${hw ? 'win' : ''}">${show(hv)}</td><td>${esc(label)}</td><td style="text-align:right" class="${aw ? 'win' : ''}">${show(av)}</td></tr>`; };
  const hi = (a, b) => a > b, lo = (a, b) => a < b;
  const split = s => (s.n ? (soccer ? `${s.w}W ${s.d}D ${s.l}L` : `${s.w}-${s.l}`) : '–'), per = (s, k) => (s.n ? s[k] / s.n : null);
  let c = tennis ? cmp('Rating', String(H.elo), String(A.elo)) + cmp('Position in this list', String(H.pos), String(A.pos)) + cmp('Record, last 12 months', `${H.w}-${H.l}`, `${A.w}-${A.l}`) + cmp('Sets won / match', dH.perFor, dA.perFor, hi) + cmp('Sets lost / match', dH.perAgainst, dA.perAgainst, lo)
    : cmp(`${L.unit} for / game`, dH.perFor, dA.perFor, hi) + cmp(`${L.unit} against / game`, dH.perAgainst, dA.perAgainst, lo);
  if (tennis) { /* ratings shown above */ } else if (L.type === 'poisson') c += cmp('Attack rating (1.00 = league avg)', m.ratings.home.attack, m.ratings.away.attack, hi) + cmp('Defence rating (lower is better)', m.ratings.home.defence, m.ratings.away.defence, lo);
  else c += cmp('Net rating (for minus against)', m.ratings.home.net, m.ratings.away.net, hi);
  c += cmp(`Last ${L.recentN} record`, split(dH.recent), split(dA.recent));
  if (!tennis) c += cmp(`Last ${L.recentN}: for / game`, per(dH.recent, 'gf'), per(dA.recent, 'gf'), hi) + cmp(`Last ${L.recentN}: against / game`, per(dH.recent, 'ga'), per(dA.recent, 'ga'), lo) + cmp('Home record', split(dH.homeSplit), split(dA.homeSplit)) + cmp('Away record', split(dH.awaySplit), split(dA.awaySplit));
  for (const [k, name] of Model.STATS[L.sport]) { const r = t => (t.counts?.[k]?.n ? t.counts[k].f / t.counts[k].n : null); if (r(H) != null && r(A) != null) c += cmp(`${name[0].toUpperCase() + name.slice(1)} / game`, r(H), r(A)); }
  if (!tennis) c += cmp('Opponent strength faced', dH.sos == null ? '–' : pct(dH.sos), dA.sos == null ? '–' : pct(dA.sos));
  c += cmp('Days since last game', String(dH.restDays ?? '–'), String(dA.restDays ?? '–')) + cmp('Current streak', dH.streak || '–', dA.streak || '–');
  html += `<div class="card"><h2>Head to head on the numbers</h2><table class="cmp"><thead><tr><th>${esc(H.name)}</th><th style="text-align:center">${tennis ? '' : `League avg ${f(S.r.baseAvg)} ${esc(L.unit)}/game`}</th><th>${esc(A.name)}</th></tr></thead><tbody>${c}</tbody></table></div>`;

  const form = (t, d) => `<div class="card" style="margin:0"><h2>${esc(t.name)}: recent games</h2><div class="chips">${d.form.map(g => `<span class="chip ${g.res}">${g.res}</span>`).join('')}</div>
    <div class="games">${d.form.map(g => `<div><span>${esc(new Date(g.d).toLocaleDateString([], { day: 'numeric', month: 'short' }))} · ${g.ha === 'a' ? 'at' : 'vs'} ${esc(g.on)}</span><b>${g.sc ? esc(g.sc) : `${g.gf}–${g.ga}`}</b></div>`).join('') || '<span class="muted">No completed games.</span>'}</div></div>`;
  html += `<div class="two" style="margin-bottom:16px">${form(H, dH)}${form(A, dA)}</div>`;

  if (tennis) html += `<div class="card note"><b>What the model uses:</b> every singles result of the last two years with its set scores, turned into a rating for each player, plus a point-by-point model for sets and games. <b>What it does not have:</b> the court surface (the feed does not give it, so a clay specialist is rated the same on grass), and fitness and injuries. Match-winner prices come from Prop-Line when bookmakers list the match; other markets need your own odds. Never stake money you cannot afford to lose.</div>`;
  else html += `<div class="card note"><b>What the model uses:</b> this season's results, recent form, home advantage, who is available (injury report, announced line-up or your own marks), rest days${L.sport === 'hockey' ? ', the starting goalie' : ''}${L.sport === 'football' ? ', the quarterback' : ''}, and each side's own rates for every team and player market shown${L.cup ? '. Cup teams are rated from their league games, adjusted for the strength of their league' : ''}.
    <b>What no free data source provides before the game:</b> ${soccer ? 'the referee (a big factor for bookings), throw-ins and goal kicks (not recorded in the feed), ' : ''}late team news, tactical changes, motivation and weather. Bookmaker prices include those, so treat an edge as a reason to look closer, not as proof. Never stake money you cannot afford to lose.</div>`;

  $('#out').innerHTML = html;
  window.scrollTo(0, scrollY);
  bind();
  updateEdges();
  saveMatch();
}

// The line under the match saying what is saved, with buttons to check again or clear your changes.
function savedNote() {
  const t = x => new Date(x).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), parts = [];
  if (S.liveAt) parts.push(S.fromSave
    ? `Odds, injuries and line-ups as checked at ${t(S.liveAt)}${S.checkErr ? ' (checking again just failed)' : ''}. <button class="lnk" data-refresh>Check again</button>`
    : `Odds, injuries and line-ups checked at ${t(S.liveAt)} and saved on this device, so this match opens straight away next time. <button class="lnk" data-refresh>Check again</button>`);
  if (hasMine(S.mine)) parts.push(`Your own odds and changes are saved too. <button class="lnk" data-reset>Clear my changes</button>`);
  else if (!S.liveAt) parts.push('Anything you change here (odds, lines, who is in or out) is saved on this device for next time.');
  return `<p class="note saved-note">${parts.join(' ')}</p>`;
}

function bind() {
  document.querySelectorAll('#out input.odds').forEach(inp => inp.addEventListener('input', () => {
    const key = inp.closest('[data-key]').dataset.key, v = parseOdds(inp.value);
    if (v) { S.odds[key] = v; S.mine.odds[key] = v; } else { delete S.odds[key]; S.mine.odds[key] = null; }
    updateEdges(); saveSoon();
  }));
  document.querySelectorAll('#out input[data-line]').forEach(inp => inp.addEventListener('change', () => {
    const v = parseFloat(inp.value); if (!Number.isFinite(v)) return;
    const k = inp.dataset.line; S.lines[k] = v; S.mine.lines[k] = v;
    // Prices for the old line no longer apply.
    const drop = x => { delete S.odds[x]; S.mine.odds[x] = null; };
    if (inp.dataset.group) document.querySelectorAll(`#out tr[data-key]`).forEach(tr => { if (tr.dataset.group === inp.dataset.group) drop(tr.dataset.key); });
    else { drop(k + '_o'); drop(k + '_u'); }
    compute();
  }));
  document.querySelectorAll('#out .seg button').forEach(b => b.addEventListener('click', () => {
    S.avail[b.dataset.team][b.dataset.pid] = +b.dataset.v; S.note[b.dataset.team][b.dataset.pid] = 'Set by you';
    (S.mine.avail[b.dataset.team] ||= {})[b.dataset.pid] = +b.dataset.v; compute();
  }));
  const ha = o => Object.fromEntries(Object.entries(o).filter(([k]) => k === 'h' || k === 'a'));
  document.querySelectorAll('#out select[data-bo]').forEach(s => s.addEventListener('change', () => { S.bestOf = S.mine.bestOf = +s.value; S.lines = {}; S.mine.lines = {}; S.odds = ha(S.odds); S.mine.odds = ha(S.mine.odds); compute(); }));
  document.querySelectorAll('#out select[data-goalie]').forEach(s => s.addEventListener('change', () => { S.goalie[s.dataset.goalie] = S.mine.goalie[s.dataset.goalie] = s.value; compute(); }));
  const again = () => { $('#home').value = S.homeId; $('#away').value = S.awayId; };
  $('#out [data-refresh]')?.addEventListener('click', () => { again(); startMatch(true); });
  $('#out [data-reset]')?.addEventListener('click', () => { S.mine = newMine(); saveMatch(); again(); startMatch(); });
  $('#out [data-askai]')?.addEventListener('click', () => { const { H, A } = S.r; if (window.Ask) window.Ask.about(L.key, S.fixture.id, `${H.name} v ${A.name} (${L.name}, ${dayTime(S.fixture.d)})`); else toast('The assistant is still loading. Try again in a moment.'); });
}

// The bookmaker's chance for every priced outcome. When every outcome of a market has a price,
// the margin is taken out by scaling the prices' chances to add up to what the model's do (1 for
// most markets, 2 for double chance); otherwise it is the raw chance in the price, margin included.
function bookChances() {
  const out = {}, prob = {}, groups = {};
  document.querySelectorAll('#out [data-key]').forEach(el => { prob[el.dataset.key] = +el.dataset.prob; });
  document.querySelectorAll('#out tr[data-key]').forEach(tr => (groups[tr.dataset.group] ||= []).push(tr.dataset.key));
  document.querySelectorAll('#out td[data-key]').forEach(td => { const k = td.dataset.key; groups['prop ' + k.slice(0, -2)] ||= [k.slice(0, -2) + '_o', k.slice(0, -2) + '_u']; });
  for (const keys of Object.values(groups)) {
    const priced = keys.filter(k => S.odds[k]), full = keys.length > 1 && priced.length === keys.length;
    const scale = full ? keys.reduce((s, k) => s + prob[k], 0) / keys.reduce((s, k) => s + 1 / S.odds[k], 0) : 1;
    for (const k of priced) out[k] = { p: Math.min(1, scale / S.odds[k]), fair: full };
  }
  return out;
}
function bookBar(bk) {
  const el = $('#bkbar'), hint = $('#bkhint'); if (!el || !S.r) return;
  if (hint) hint.innerHTML = '';
  const m = S.r.m, keys = m.pDraw != null ? ['h', 'd', 'a'] : ['h', 'a'];
  if (!keys.every(k => bk[k]?.fair)) {
    const where = L.sport === 'tennis' ? 'No bookmaker prices for this match. Type both players\' odds under Match winner below' : `${S.live?.provider ? 'Not every result price came through.' : 'No bookmaker prices for this match yet.'} Type the odds for every result under All markets below`;
    el.innerHTML = ''; if (hint) hint.innerHTML = `<div class="blab nobk">Bookmaker: ${where} to see their chance here.</div>`; return;
  }
  el.innerHTML = `<div class="blab">Bookmaker (from the odds below, margin removed)</div><div class="pbar bk">${keys.map(k => `<div class="${k}" style="width:${bk[k].p * 100}%">${pct(bk[k].p)}</div>`).join('')}</div>`;
}

function updateEdges() {
  const found = [], bk = bookChances();
  bookBar(bk);
  document.querySelectorAll('#out [data-key]').forEach(el => {
    const o = S.odds[el.dataset.key], p = +el.dataset.prob, imp = el.querySelector('.imp'), ed = el.querySelector('.edge');
    if (!o) { if (imp) { imp.textContent = el.tagName === 'TR' ? '–' : ''; imp.className = 'imp'; } ed.textContent = el.tagName === 'TR' ? '–' : ''; ed.className = 'edge flat'; return; }
    const edge = p * o - 1;
    const b = bk[el.dataset.key];
    if (imp && b) { imp.textContent = (el.tagName === 'TR' ? '' : ' bookie ') + pct(b.p, 1); imp.className = 'imp' + (b.fair ? '' : ' raw'); imp.title = b.fair ? 'Bookmaker\'s chance, margin removed' : 'Includes the bookmaker\'s margin: enter odds for every outcome to remove it'; }
    ed.className = 'edge ' + (edge >= 0.03 ? 'pos' : edge < 0 ? 'neg' : 'flat');
    ed.innerHTML = ' ' + (edge >= 0 ? '+' : '') + (edge * 100).toFixed(1) + '%' + (edge >= 0.05 && el.tagName === 'TR' ? '<span class="tag hide-s">MODEL HIGHER</span>' : '');
    if (edge >= 0.03) { const label = el.tagName === 'TR' ? el.cells[0].childNodes[0].textContent : `${el.parentNode.cells[0].textContent.trim()} ${el.dataset.key.endsWith('_o') ? 'over' : 'under'}`; found.push({ label, edge, o, p, b: b?.p }); }
  });
  const box = $('#value'); if (!box) return;
  if (!Object.keys(S.odds).length) { box.innerHTML = '<span class="muted">Edge = how much the model expects back per 1 unit staked at that price, beyond break-even. Enter odds to see it.</span>'; return; }
  found.sort((a, b) => b.edge - a.edge);
  box.innerHTML = found.length
    ? '<b>Where the model is higher than the odds:</b> ' + found.slice(0, 8).map(x => `${esc(x.label)} at ${x.o.toFixed(2)} (model ${pct(x.p)}${x.b != null ? `, bookmaker ${pct(x.b)}` : ''}, edge +${(x.edge * 100).toFixed(1)}%)`).join(' · ') + (found[0].edge > 0.2 ? '<br><span class="muted">An edge this large usually means the bookmaker knows something the model does not.</span>' : '')
    : '<b>Nothing stands out at these prices.</b> <span class="muted">The model does not rate any entered outcome as better than its odds.</span>';
}

// ---------- Team news ----------
const injRow = (name, status, imp, sub) => `<div class="inj"><span>${esc(name)}${sub ? `<small class="muted" style="display:block;font-size:11.5px">${esc(sub)}</small>` : ''}</span><span class="st ${stCls(status)}">${esc(status)}</span><span class="sh">${imp != null ? pct(imp) + ' of output' : 'not a regular'}</span></div>`;
const headsList = (news, n = 6) => (news || []).slice(0, n).map(x => `<li><a href="${esc(x.u || '#')}" target="_blank" rel="noopener">${esc(x.h)}</a><small>${x.ty === 'Preview' ? 'Match preview' : 'News'}${x.d ? ' · ' + esc(ago(x.d)) : ''}</small></li>`).join('');
// On the match page: who is out or doubtful for each side (with how much of the team's usual
// output they account for), whether line-ups are in, and the latest headlines about either team.
function newsCard() {
  if (L.sport === 'tennis' || !S.live) return '';
  const { H, A } = S.r, lv = S.live;
  const side = t => {
    const prof = new Map((t.profile?.players || []).map(p => [p.id, p])), lu = lv.lineup?.[t.id];
    const rows = (lv.injuries?.[t.id] || []).map(i => ({ ...i, imp: prof.get(i.id)?.importance ?? null })).sort((x, y) => (y.imp ?? -1) - (x.imp ?? -1));
    return `<div class="side"><span>${esc(t.name)}</span><span style="color:var(--good)">${lu ? 'Line-up announced' : ''}</span></div>` + (rows.length ? rows.map(i => injRow(i.name, i.status, i.imp)).join('') : `<div class="inj"><span class="muted">${noneTxt(L.sport, lu)}</span></div>`);
  };
  const heads = headsList(lv.news);
  return `<div class="card"><h2>Team news</h2>${side(H)}${side(A)}${heads ? `<div class="side" style="margin-top:18px"><span>Latest headlines</span></div><ul class="heads">${heads}</ul>` : ''}
    <p class="note" style="margin:12px 0 0">The injury report and line-ups are already in the numbers above: change anyone under availability. The model cannot read articles, so check the headlines for late news it may not have.</p></div>`;
}
// The Team news tab: the biggest absences across all matches in the next 24 hours, then each match.
function renderNews() {
  const box = $('#news'), ms = NEWS.matches.filter(m => sportOf(m.c) !== 'tennis' && new Date(m.d) > Date.now() - 2 * 3600000);
  if (!ms.length) { box.innerHTML = emptyBox('No team news yet', 'It appears here for matches in the next 24 hours, after the next update.'); return; }
  const abs = ms.flatMap(m => [['home', m.hn], ['away', m.an]].flatMap(([s, tn]) => m[s].inj.filter(i => (i.imp ?? 0) >= 0.04 && stCls(i.s) !== 'ok').map(i => ({ ...i, tn, m })))).sort((a, b) => b.imp - a.imp).slice(0, 15);
  let html = `<p class="note" style="margin:-8px 2px 12px">Checked ${esc(ago(NEWS.generated))}. "Of output" = the player's share of what the team usually produces, from recent games.</p>`;
  if (abs.length) html += `<div class="card"><h2>Biggest absences</h2>${abs.map(i => injRow(i.n, i.s, i.imp, `${i.tn} · ${compName(i.m.c)} · ${hm(i.m.d)}`)).join('')}</div>`;
  html += ms.map((m, i) => {
    const p = m.p, nm = k => (k === 'h' ? m.hn : k === 'a' ? m.an : 'Draw');
    const side = (s, tn) => { const x = m[s]; return `<div class="side"><span>${esc(tn)}</span><span style="color:var(--good)">${x.lu ? 'Line-up in' : ''}</span></div>` + (x.inj.length ? x.inj.slice(0, 8).map(j => injRow(j.n, j.s, j.imp)).join('') : `<div class="inj"><span class="muted">${noneTxt(sportOf(m.c), x.lu)}</span></div>`); };
    const heads = headsList(m.news, 3);
    return `<div class="card nwm"><div class="top2"><span class="tt">${esc(m.hn)} v ${esc(m.an)}</span><span class="when">${esc(compName(m.c))} · ${esc(hm(m.d))}</span></div>
      <div class="meta" style="display:flex;gap:8px;align-items:center;margin:10px 0 2px"><div class="lbar" style="height:6px"><i class="h" style="width:${p.h * 100}%"></i>${p.d != null ? `<i class="d" style="width:${p.d * 100}%"></i>` : ''}<i class="a" style="width:${p.a * 100}%"></i></div></div>
      <div class="note">Model: <b style="color:var(--text)">${esc(nm(m.pk))} ${pct(p[m.pk])}</b>${m.bk ? ` · bookmaker: ${esc(nm(Object.keys(m.bk).reduce((x, y) => (m.bk[y] > m.bk[x] ? y : x))))} ${pct(Math.max(...Object.values(m.bk)))}` : ''}</div>
      ${side('home', m.hn)}${side('away', m.an)}${heads ? `<div class="side" style="margin-top:14px"><span>Headlines</span></div><ul class="heads">${heads}</ul>` : ''}
      <button class="go" data-open="${i}" style="width:100%;margin-top:12px">Open match</button></div>`;
  }).join('');
  box.innerHTML = html;
  box.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => { const m = ms[+b.dataset.open], f = FX.find(x => x.c === m.c && x.id === m.id) || { c: m.c, id: m.id, d: m.d, h: m.h, a: m.a, hn: m.hn, an: m.an }; openFixture(f); }));
}

// ---------- Pick history ----------
let histFilter = 'all';
async function renderHistory() {
  const box = $('#hist');
  if (!HIST || Date.now() - HIST.at > 600000) {
    box.innerHTML = '<div class="card muted">Loading…</div>';
    try { HIST = { d: await getJSON('data/history.json' + (renderHistory.bust || '')), at: Date.now() }; } catch { box.innerHTML = emptyBox('No history yet', 'It starts with the next update of the site.'); return; }
  }
  const H = HIST.d, t = H.totals || {}, recent = H.recent || [];
  if (!recent.length) { box.innerHTML = emptyBox('Nothing locked yet', 'Picks are locked for every match in the 24 hours before kick-off.'); return; }
  const frac = (a, b) => (b ? `${a}/${b}` : '–'), rate = (a, b) => (b ? pct(a / b) : '–');
  let html = `<p class="note" style="margin:-8px 2px 12px">Since ${esc(new Date(H.since).toLocaleDateString([], { day: 'numeric', month: 'long' }))}: ${H.count} matches locked, ${t.games || 0} finished and graded. Updated ${esc(ago(H.generated))}.</p>`;
  if (t.games) {
    html += `<div class="tiles">
      <div class="tile"><div class="k">Result picks</div><div class="v">${rate(t.pkHit, t.pk)}</div><div class="s">${frac(t.pkHit, t.pk)} right: the model's pick for win, draw or loss</div></div>
      <div class="tile"><div class="k">Bookmaker favourite</div><div class="v">${rate(t.bkHit, t.bkGames)}</div><div class="s">${frac(t.bkHit, t.bkGames)} on games with prices; the model ${frac(t.mdlOnBk, t.bkGames)} on the same games</div></div>
      <div class="tile"><div class="k">Confident picks</div><div class="v">${rate(t.topHit, t.top)}</div><div class="s">${frac(t.topHit, t.top)} right; the model said ${t.top ? pct(t.topSaid / t.top) : '–'} on average</div></div>
      <div class="tile ${t.val ? (t.valProfit >= 0 ? 'g' : 'b') : ''}"><div class="k">Value picks</div><div class="v">${t.val ? (t.valProfit >= 0 ? '+' : '') + t.valProfit.toFixed(1) + 'u' : '–'}</div><div class="s">${t.val ? `${t.valWon} of ${t.val} won at the locked prices, 1 unit each` : 'Where the model beat the price by 5%+'}</div></div></div>`;
    html += `<div class="card"><h2>Where it goes wrong</h2>${H.patterns?.length ? `<ul class="rv" style="margin:0">${H.patterns.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<span class="muted">Patterns show once about 10 matches are graded.</span>'}
      <p class="note" style="margin:10px 0 0">Each finished match below has its own review: tap it.</p></div>`;
    const sp = Object.entries(H.bySport || {});
    if (sp.length > 1) html += `<div class="card"><h2>By sport</h2><div class="scroll"><table><thead><tr><th>Sport</th><th>Games</th><th>Result</th><th>Confident</th><th>Value</th></tr></thead><tbody>${sp.map(([k, v]) => `<tr><td>${esc(SPORTS_UI.find(x => x[0] === k)?.[1] || k)}</td><td>${v.games}</td><td>${rate(v.pkHit, v.pk)}</td><td>${rate(v.topHit, v.top)}</td><td>${v.val ? (v.valProfit >= 0 ? '+' : '') + v.valProfit.toFixed(1) + 'u' : '–'}</td></tr>`).join('')}</tbody></table></div></div>`;
  }
  const F = [['all', 'All'], ['right', 'Pick right'], ['wrong', 'Pick wrong'], ['up', 'Upcoming']];
  html += `<div class="chiprow" id="hf">${F.map(([k, n]) => `<button data-f="${k}" class="${histFilter === k ? 'on' : ''}">${n}</button>`).join('')}</div>`;
  const list = recent.filter(r => histFilter === 'all' || (histFilter === 'up' ? !r.st : histFilter === 'right' ? r.ok?.pk === true : r.ok?.pk === false));
  html += list.length ? list.map(histCard).join('') : emptyBox('Nothing here', 'No matches in this filter yet.');
  box.innerHTML = html;
  box.querySelectorAll('#hf button').forEach(b => b.addEventListener('click', () => { histFilter = b.dataset.f; renderHistory(); }));
}
function histCard(r) {
  const nm = k => (k === 'h' ? r.hn : k === 'a' ? r.an : 'Draw'), mark = w => `<span class="yn ${w === true ? 'y' : w === false ? 'n' : 'p'}">${w === true ? '✓' : w === false ? '✗' : '–'}</span>`;
  const done = r.st === 'done', voided = r.st === 'void';
  const status = done ? 'Final' : voided ? esc(r.why || 'Not played') : 'Locked · starts ' + esc(hm(r.d));
  const b = [];
  if (done) {
    b.push(`<span class="badge ${r.ok.pk ? 'ok' : r.ok.pk === false ? '' : 'n'}">Pick ${esc(nm(r.pk))} ${pct(r.p[r.pk])} ${r.ok.pk ? '✓' : r.ok.pk === false ? '✗' : '–'}</span>`);
    if (r.bf) b.push(`<span class="badge n">Bookie fav ${r.ok.bk ? '✓' : '✗'}</span>`);
    const g = r.top.filter(p => p.w != null); if (g.length) b.push(`<span class="badge ${g.filter(p => p.w).length / g.length >= 0.6 ? 'ok' : 'w'}">Confident ${g.filter(p => p.w).length}/${g.length}</span>`);
    const v = r.val.filter(p => p.w != null); if (v.length) { const u = v.reduce((s, p) => s + (p.w ? p.o - 1 : -1), 0); b.push(`<span class="badge ${u >= 0 ? 'ok' : ''}">Value ${u >= 0 ? '+' : ''}${u.toFixed(2)}u</span>`); }
  } else if (!voided) b.push(`<span class="badge n">Pick ${esc(nm(r.pk))} ${pct(r.p[r.pk])}</span>`, ...(r.val.length ? [`<span class="badge w">${r.val.length} value pick${r.val.length > 1 ? 's' : ''}</span>`] : []));
  const picks = r.top.map(p => `<li><span>${esc(p.l)} <span class="muted">· ${esc(p.g)}</span></span><span style="white-space:nowrap">${pct(p.p)} ${mark(p.w)}</span></li>`).join('');
  const vals = r.val.map(p => `<li><span>${esc(p.l)} <span class="muted">· ${esc(p.g)} at ${p.o.toFixed(2)}</span></span><span style="white-space:nowrap">${pct(p.p)} ${mark(p.w)}</span></li>`).join('');
  return `<details class="card hm"><summary><div class="row1"><span>${esc(compName(r.c))} · ${esc(dayTime(r.d))}</span><span>${status}</span></div>
    <div class="row2"><div class="tn"><span>${esc(r.hn)}</span></div><div class="sc">${done ? r.sc[0] : ''}</div><div class="tn"><span>${esc(r.an)}</span></div><div class="sc">${done ? r.sc[1] : ''}</div></div>
    <div class="row3">${b.join('')}</div></summary>
    <div class="body">${done && r.rv?.length ? `<div class="side" style="margin-top:12px"><span>Review</span></div><ul class="rv">${r.rv.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${picks ? `<div class="side" style="margin-top:12px"><span>Confident picks</span></div><ul class="plist">${picks}</ul>` : ''}
      ${vals ? `<div class="side" style="margin-top:12px"><span>Value picks (model above the price)</span></div><ul class="plist">${vals}</ul>` : ''}
      <p class="note" style="margin:10px 0 0">Locked before kick-off: model ${esc(r.hn)} ${pct(r.p.h)}${r.p.d != null ? `, draw ${pct(r.p.d)}` : ''}, ${esc(r.an)} ${pct(r.p.a)}${r.bk ? `; bookmaker ${pct(r.bk.h)}${r.bk.d != null ? ` / ${pct(r.bk.d)}` : ''} / ${pct(r.bk.a)}` : ''}. Expected score ${r.e[0].toFixed(1)}–${r.e[1].toFixed(1)}.</p></div></details>`;
}

// For the assistant (ai.js): the data and helpers it reads through its tools.
window.App = {
  esc, getJSON, compName, sportOf, showView, toast, themePref, setTheme,
  get index() { return index; }, get FX() { return FX; }, get NEWS() { return NEWS; }, get NEWSBY() { return NEWSBY; },
  CUR: () => CUR, loadData: key => leagueData(key),
  fetchLive: async (L, id) => Model.parseLive(await getJSON(`${FEED}${L.sport}/${L.key}/summary?event=${id}`), L),
  SpeechRec: window.SpeechRecognition || window.webkitSpeechRecognition || null,
};

init().catch(e => { $('#out').innerHTML = `<div class="card err">${esc(e.message)}</div>`; showView('match', false); });
