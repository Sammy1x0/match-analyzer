// Ask: a Claude assistant inside the site. It answers from the site's own data (fixtures, the model's
// analysis of any match with live prices, injuries and line-ups, today's team news, the pick history,
// the backtest) through tools that run here in the browser, and can search the web for late news.
// The keys are the user's own, typed into Settings: Claude (the brain) and optionally Google Cloud
// (a natural voice). They are kept only in this browser (localStorage), each sent only to its own
// service, and never in the site's files.
import Anthropic from 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.15.0/+esm';

const App = window.App;
const { esc } = App;
const SETTINGS_KEY = 'match-analyzer-ai-settings-v1', CHAT_KEY = 'match-analyzer-ai-chat-v1';
// Prices per million tokens [input, output, cache read, cache write], for the cost estimate under answers.
const MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Most thorough analysis', price: [4, 20, 0.2, 5], fallbacks: true },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'Faster, about half the price', price: [2, 10, 0.1, 2.5], fallbacks: true },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Cheapest, shorter answers', price: [0.1, 0.5, 0.01, 0.125], fallbacks: false },
];
const DEFAULTS = { key: '', model: 'claude-opus-5-5', effort: 'medium', web: true, speak: false, voice: 'phone', gkey: '', gvoice: '', glang: '' };
const readJSON = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
let conf = { ...DEFAULTS, ...(readJSON(SETTINGS_KEY) || {}) };
// history: the conversation exactly as sent to the API (never edited, only appended to).
// shown: what the chat displays. Both are kept on this device until "New chat".
let chat = readJSON(CHAT_KEY) || { history: [], shown: [] };
let busy = null; // AbortController of the answer being written

const $ = s => document.querySelector(s);
const pct = p => (p == null ? null : Math.round(p * 1000) / 10);
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localTime = d => new Date(d).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const localDay = d => new Date(d).toLocaleDateString('en-CA'); // YYYY-MM-DD in the user's time zone

// ---------- Tools: the site's data, for the assistant ----------
const SPORTS = ['soccer', 'basketball', 'football', 'hockey', 'baseball', 'tennis'];
const TOOLS = [
  {
    name: 'list_fixtures',
    description: 'Upcoming fixtures the site covers (leagues for the next 8 days, cups further ahead, tennis for 3 weeks). Each has the competition key, match id, kick-off in UTC and in the user\'s local time, both sides and, for matches in the next 24 hours, the model\'s chances and how many key players are out. Use it to find matches before analysing them.',
    input_schema: { type: 'object', properties: {
      day: { type: 'string', description: '"today", "tomorrow", or a date YYYY-MM-DD in the user\'s time zone. Leave out for all days.' },
      sport: { type: 'string', enum: SPORTS },
      competition: { type: 'string', description: 'Competition key, for example eng.1, nba, uefa.champions, atp' },
      team: { type: 'string', description: 'Part of a team or player name' },
    }, additionalProperties: false },
  },
  {
    name: 'analyse_match',
    description: 'The site\'s full analysis of one fixture, with the live bookmaker prices, injury report, announced line-ups and headlines from the data feed: the chance of each result from the model and from the bookmaker, expected score, the model\'s pick in every market with its probability, spots where the model\'s chance beats the price, who is missing and what share of the team\'s output they account for, likely goalie or starting pitcher, form, home and away records, rest days, this season\'s meetings, and how the model has done in this competition. Takes a few seconds.',
    input_schema: { type: 'object', properties: {
      competition: { type: 'string', description: 'Competition key from list_fixtures' },
      match_id: { type: 'string', description: 'Match id from list_fixtures' },
    }, required: ['competition', 'match_id'], additionalProperties: false },
  },
  {
    name: 'team_news',
    description: 'Team news for every match in the next 24 hours, checked every 15 minutes: injuries and doubts with each player\'s share of team output, whether line-ups are announced, the latest headlines, and the model\'s and bookmaker\'s favourite. Soccer feeds carry no injury report, only line-ups about an hour before kick-off.',
    input_schema: { type: 'object', properties: { sport: { type: 'string', enum: SPORTS }, competition: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'pick_history',
    description: 'The site\'s live record: picks locked before kick-off and graded after. Totals against the bookmaker\'s favourite, value-pick profit and loss at the locked prices, patterns of where it goes wrong, and recent finished matches with their picks and reviews.',
    input_schema: { type: 'object', properties: {
      sport: { type: 'string', enum: SPORTS },
      limit: { type: 'integer', description: 'Recent finished matches to include, 1 to 40 (default 15)' },
    }, additionalProperties: false },
  },
  {
    name: 'backtest_record',
    description: 'How the model did when this season\'s past games were replayed, per competition: how often its winner pick was right against the bookmaker\'s favourite, the profit or loss from betting where it beat the price, and hit rates by market.',
    input_schema: { type: 'object', properties: { competition: { type: 'string', description: 'Leave out for every competition' } }, additionalProperties: false },
  },
].map(t => ({ ...t, eager_input_streaming: true }));
const WEB_SEARCH = { type: 'web_search_20260318', name: 'web_search', max_uses: 5 };

// Tool inputs are checked before use (they stream in as written, so they are not validated by the API).
function checkInput(name, x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'input must be an object';
  const str = k => x[k] === undefined || typeof x[k] === 'string';
  if (name === 'analyse_match') return typeof x.competition === 'string' && typeof x.match_id === 'string' ? null : 'competition and match_id are required strings';
  if (!['day', 'competition', 'team'].every(str)) return 'day, competition and team must be strings';
  if (x.sport !== undefined && !SPORTS.includes(x.sport)) return 'unknown sport';
  if (x.limit !== undefined && !Number.isInteger(x.limit)) return 'limit must be a whole number';
  return null;
}

function listFixtures({ day, sport, competition, team }) {
  const today = localDay(Date.now()), tomorrow = localDay(Date.now() + 86400000);
  const want = day === 'today' ? today : day === 'tomorrow' ? tomorrow : day;
  const t = team?.toLowerCase();
  const rows = App.FX.filter(f => (!want || localDay(f.d) === want) && (!sport || App.sportOf(f.c) === sport) && (!competition || f.c === competition)
    && (!t || f.hn.toLowerCase().includes(t) || f.an.toLowerCase().includes(t)));
  const out = rows.slice(0, 80).map(f => {
    const nw = App.NEWSBY.get(`${f.c}:${f.id}`);
    const o = { competition: f.c, competition_name: App.compName(f.c), match_id: f.id, kickoff_utc: f.d, kickoff_local: localTime(f.d), home: f.hn, away: f.an };
    if (f.n) o.neutral_venue = true;
    if (nw) {
      o.model_chance_pct = { home: pct(nw.p.h), draw: pct(nw.p.d), away: pct(nw.p.a) };
      if (nw.bk) o.bookmaker_chance_pct = { home: pct(nw.bk.h), draw: pct(nw.bk.d), away: pct(nw.bk.a) };
      o.key_players_out = [...nw.home.inj, ...nw.away.inj].filter(i => /out|injur|suspend|reserve/i.test(i.s) && (i.imp ?? 0) >= 0.05).length;
    }
    return o;
  });
  return { count: rows.length, shown: out.length, note: rows.length > out.length ? 'More matches exist: narrow by day, sport or competition.' : undefined, fixtures: out };
}

async function analyseMatch({ competition, match_id }) {
  const f = App.FX.find(x => x.c === competition && x.id === match_id);
  if (!f) throw new Error('That match is not in the fixture list. Use list_fixtures to find the competition key and match id.');
  const L = await App.loadData(f.c), teams = new Map(L.teams.map(t => [t.id, t])), H = teams.get(f.h), A = teams.get(f.a);
  if (!H || !A) throw new Error('One of the sides is not in the data yet; it appears after the next update.');
  const tennis = L.sport === 'tennis', fx = L.fixtures.find(x => x.id === f.id) || f;
  let live = null, liveErr = null;
  if (!tennis) { try { live = await App.fetchLive(L, f.id); } catch (e) { liveErr = e.message; } }
  const st = Model.matchSetup(L, H, A, fx, live);
  const r = Model.analyse(L, teams, H, A, st, { neutral: !!f.n, matchDate: new Date(f.d), soon: true }), m = r.m;
  const prob = Object.fromEntries(m.markets.map(k => [k.key, k.prob])), label = Object.fromEntries(m.markets.map(k => [k.key, `${k.group}: ${k.label}`]));
  const track = App.index.track?.[L.key];
  const fam = g => { for (const t of [H, A]) if (g.startsWith(t.name + ' ')) return 'Team ' + g.slice(t.name.length + 1); return g; };
  const keys = m.pDraw != null ? ['h', 'd', 'a'] : ['h', 'a'];
  const out = {
    match: { competition: L.name, kickoff_local: localTime(f.d), home: H.name, away: A.name, neutral_venue: !!f.n || undefined, best_of_sets: tennis ? st.bestOf : undefined },
    model: { chance_pct: { home: pct(m.pHome), draw: pct(m.pDraw), away: pct(m.pAway) }, [tennis ? 'expected_sets' : 'expected_score']: [r2(m.expHome), r2(m.expAway)], expected_score_before_availability_and_rest: m.base && !tennis ? [r2(m.base.home), r2(m.base.away)] : undefined },
  };
  if (tennis) Object.assign(out.model, { expected_games: r2(m.expGames), chance_home_wins_a_set_pct: pct(m.pSet), ratings: { home: H.elo, away: A.elo }, list_positions: { home: H.pos, away: A.pos } });
  if (keys.every(k => st.odds[k] > 1)) {
    const inv = keys.map(k => 1 / st.odds[k]), s = inv.reduce((a, b) => a + b, 0);
    out.bookmaker = { source: tennis ? 'Prop-Line (middle price of several bookmakers)' : live?.provider || 'data feed', decimal_odds: Object.fromEntries(Object.entries(st.odds).map(([k, o]) => [label[k] || k, r2(o)])), result_chance_pct_margin_removed: Object.fromEntries(keys.map((k, i) => [{ h: 'home', d: 'draw', a: 'away' }[k], pct(inv[i] / s)])), lines: st.lines };
  } else out.bookmaker = tennis ? 'No bookmaker prices for this match.' : liveErr ? `Live prices could not be loaded (${liveErr}).` : 'No bookmaker prices in the feed for this match yet.';
  out.model_vs_price = Object.entries(st.odds).filter(([k]) => prob[k] != null).map(([k, o]) => ({ outcome: label[k], model_pct: pct(prob[k]), decimal_odds: r2(o), price_implied_pct: pct(1 / o), edge_pct: pct(prob[k] * o - 1) }));
  out.confident_picks = Model.topPicks(m).map(p => ({ market: p.g, pick: p.label, model_pct: pct(p.prob), right_this_season_pct: pct(track?.families?.[p.prop ? `Player: ${p.prop.stat}` : fam(p.g)]?.hit) ?? undefined }));
  const byGroup = {};
  for (const k of m.markets) if (m.groups[k.group].pick) { const b = byGroup[k.group]; if (!b || k.prob > b.prob) byGroup[k.group] = k; }
  out.pick_in_every_market = Object.values(byGroup).map(k => `${k.group}: ${k.label} ${pct(k.prob)}%`);
  if (m.props?.length) out.player_lines = m.props.slice(0, 40).map(p => `${p.player} ${p.stat.replace(/ \(.*/, '')} ${p.pOver >= p.pUnder ? 'over' : 'under'} ${p.line} (${pct(Math.max(p.pOver, p.pUnder))}%, average ${r2(p.mean)})`);
  // Who is missing
  if (!tennis) {
    out.availability = {};
    for (const [side, t] of [['home', H], ['away', A]]) {
      const prof = t.profile, a = r.avail[side];
      const players = (prof?.players || []).map(p => ({ p, v: st.avail[t.id][p.id] ?? 1 })).filter(x => x.v < 1).map(x => ({ name: x.p.name, position: x.p.pos, share_of_output_pct: pct(x.p.importance), status: st.note[t.id][x.p.id] || (x.v < 0.5 ? 'Out' : 'Doubtful') }));
      const g = prof?.goalies?.find(x => x.id === st.goalie[t.id]);
      out.availability[side] = {
        team: t.name, missing_share_of_usual_output_pct: pct(a.missing), line_up_announced: !!live?.lineup?.[t.id], not_fully_available: players.slice(0, 12),
        injury_report: (live?.injuries?.[t.id] || []).map(i => `${i.name}: ${i.status}`),
        expected_starter: g ? `${g.name} (${g.ra9 ? `${r2(g.ra9)} runs per 9 innings` : `${g.sv?.toFixed(3)} save rate`}${live?.probable?.[t.id] === g.id ? ', announced' : ''})` : undefined,
        back_to_back: r[side === 'home' ? 'dH' : 'dA'].b2b ? true : undefined,
      };
    }
  }
  const soccer = L.sport === 'soccer', rec = x => (soccer ? `${x.w}W ${x.d}D ${x.l}L` : `${x.w}-${x.l}`);
  const form = (t, d) => ({ season: tennis ? `${t.w}-${t.l} in 12 months` : soccer ? `${t.w}W ${t.t || 0}D ${t.l}L` : `${t.w}-${t.l}${t.otl ? `-${t.otl} (overtime losses last)` : ''}`, [`last_${L.recentN}`]: `${rec(d.recent)}, ${tennis ? 'winning' : 'scoring'} ${r2(d.recent.n ? d.recent.gf / d.recent.n : 0)} and ${tennis ? 'losing' : 'conceding'} ${r2(d.recent.n ? d.recent.ga / d.recent.n : 0)} ${tennis ? 'sets' : ''} a game`.replace(/ {2}/g, ' '),
    per_game_for_against: [r2(d.perFor), r2(d.perAgainst)], home_record: tennis ? undefined : rec(d.homeSplit), away_record: tennis ? undefined : rec(d.awaySplit),
    streak: d.streak, days_since_last_game: d.restDays, last_games: d.form.slice(0, 6).map(g => `${g.res} ${g.gf}-${g.ga} ${g.ha === 'a' ? 'at' : 'vs'} ${g.on}`) });
  out.form = { home: form(H, r.dH), away: form(A, r.dA) };
  const meet = (H.played || []).filter(g => g.o === A.id);
  if (meet.length) out.meetings_this_season = meet.map(g => `${H.name} ${g.gf}-${g.ga} ${A.name} (${g.ha === 'h' ? 'home' : 'away'})`);
  if (tennis && fx.h2h) out.head_to_head_last_two_years = fx.h2h;
  if (live?.news?.length) out.headlines = live.news.map(n => `${n.h} (${n.ty === 'Preview' ? 'match preview' : 'news'}, ${n.d ? new Date(n.d).toISOString().slice(0, 10) : 'undated'})`);
  if (track) out.model_record_this_competition = track.games ? { games_replayed: track.games, model_winner_right_pct: pct(track.modelHit), bookmaker_favourite_right_pct: pct(track.marketHit), value_bets: track.bets, return_per_unit_pct: pct(track.roi) } : { matches_replayed: track.tested, winner_right_pct: pct(track.winnerHit) };
  return out;
}

function teamNews({ sport, competition }) {
  const ms = App.NEWS.matches.filter(m => (!sport || App.sportOf(m.c) === sport) && (!competition || m.c === competition) && new Date(m.d) > Date.now() - 2 * 3600000);
  return { checked: App.NEWS.generated, matches: ms.map(m => ({
    competition: App.compName(m.c), competition_key: m.c, match_id: m.id, kickoff_local: localTime(m.d), home: m.hn, away: m.an,
    model_chance_pct: { home: pct(m.p.h), draw: pct(m.p.d), away: pct(m.p.a) }, bookmaker_chance_pct: m.bk ? { home: pct(m.bk.h), draw: pct(m.bk.d), away: pct(m.bk.a) } : undefined,
    home_injuries: m.home.inj.map(i => `${i.n}: ${i.s}${i.imp != null ? ` (${pct(i.imp)}% of output)` : ''}`), away_injuries: m.away.inj.map(i => `${i.n}: ${i.s}${i.imp != null ? ` (${pct(i.imp)}% of output)` : ''}`),
    line_ups_announced: { home: m.home.lu, away: m.away.lu }, headlines: (m.news || []).map(n => n.h),
  })) };
}

async function pickHistory({ sport, limit = 15 }) {
  const H = await App.getJSON('data/history.json');
  const n = Math.max(1, Math.min(40, limit));
  const recent = H.recent.filter(r => r.st === 'done' && (!sport || r.s === sport)).slice(0, n).map(r => ({
    match: `${r.hn} v ${r.an}`, competition: App.compName(r.c), date: r.d.slice(0, 10), score: r.sc.join('-'),
    result_pick: `${r.pk === 'h' ? r.hn : r.pk === 'a' ? r.an : 'Draw'} ${pct(r.p[r.pk])}% - ${r.ok.pk ? 'right' : r.ok.pk === false ? 'wrong' : 'void'}`,
    bookmaker_favourite_right: r.ok.bk ?? undefined, confident_picks: r.top.map(p => `${p.l} (${p.g}) ${pct(p.p)}% ${p.w === true ? 'right' : p.w === false ? 'wrong' : 'void'}`),
    value_picks: r.val.map(p => `${p.l} (${p.g}) at ${p.o} ${p.w === true ? 'won' : p.w === false ? 'lost' : 'void'}`), review: r.rv,
  }));
  return { since: H.since, matches_locked: H.count, totals: H.totals, by_sport: H.bySport, patterns: H.patterns, worst_and_best_markets: H.families?.slice(0, 20), recent_finished: recent,
    upcoming_locked: H.recent.filter(r => !r.st && (!sport || r.s === sport)).length };
}

function backtestRecord({ competition }) {
  const T = App.index.track || {}, row = (k, t) => ({ competition: App.compName(k), key: k, ...(t.games ? { games_with_prices: t.games, model_winner_right_pct: pct(t.modelHit), bookmaker_favourite_right_pct: pct(t.marketHit), value_bets: t.bets, return_per_unit_pct: pct(t.roi) } : { matches_replayed: t.tested, winner_right_pct: pct(t.winnerHit) }),
    markets: Object.entries(t.families || {}).sort((a, b) => b[1].n - a[1].n).slice(0, 25).map(([f, v]) => `${f}: picks said ${pct(v.said)}%, right ${pct(v.hit)}% of ${v.n}`) });
  if (competition) { if (!T[competition]) throw new Error('No backtest for that competition key.'); return row(competition, T[competition]); }
  return Object.entries(T).map(([k, t]) => { const x = row(k, t); delete x.markets; return x; });
}

const RUN = { list_fixtures: listFixtures, analyse_match: analyseMatch, team_news: teamNews, pick_history: pickHistory, backtest_record: backtestRecord };
const STATUS = { list_fixtures: 'Checking the fixtures', analyse_match: 'Running the model on the match', team_news: 'Reading the team news', pick_history: 'Checking the pick history', backtest_record: 'Checking the backtest', web_search: 'Searching the web' };

// ---------- The conversation with Claude ----------
const SYSTEM = `You are the analyst inside Match Analyzer, a sports analysis web app the user built for themselves. It covers soccer leagues and cups, the NBA, NFL, NHL, MLB and ATP/WTA tennis. The user reads your answers on a phone.

How to work:
- Get facts from the tools, not from memory: fixtures, prices, injuries, line-ups, form and the model's numbers all come from them. Each user message starts with the current date, time and time zone.
- For a question about a particular match, call analyse_match (find it with list_fixtures first if you need the id). For "today" or "tonight" questions use list_fixtures or team_news, and analyse the matches that matter. When web_search is available, use it for late news the feed may lack: press-conference fitness updates, rotation, suspensions, weather, motivation. Say where each fact comes from.
- Be thorough and concrete. Tables suit injury lists and picks with probabilities and prices. Give kick-off times in the user's local time. Keep the formatting simple: short headings, bullet points, tables, bold for key numbers.

Being straight with the user:
- The model's picks are leans, never certainties. Never call anything a lock, banker, sure win or guaranteed.
- When this season's past games were replayed, the bookmaker's prices were closer to what happened than the model in every sport, and betting every spot where the model beat the price lost money overall. backtest_record and pick_history have the numbers; quote them when they matter.
- When the model and the bookmaker disagree a lot, the price usually knows something (an injury, rotation, a line-up change). Say so and look at the team news.
- Don't just name favourites. Explain why, with the numbers; show where the model rates an outcome higher than the price, and the risks against it.
- Never suggest stake sizes or chasing losses. If asked about staking, suggest only small fixed amounts the user can afford to lose.
- If a tool fails or something is missing, say so plainly instead of guessing.`;

let client = null;
const getClient = () => {
  if (!conf.key) throw new NeedKey();
  if (!client || client._key !== conf.key) { client = new Anthropic({ apiKey: conf.key, dangerouslyAllowBrowser: true }); client._key = conf.key; }
  return client;
};
class NeedKey extends Error {}

function request() {
  const model = MODELS.find(x => x.id === conf.model) || MODELS[0];
  const p = {
    model: model.id, max_tokens: 32000, system: SYSTEM, messages: chat.history,
    tools: conf.web ? [...TOOLS, WEB_SEARCH] : TOOLS, output_config: { effort: conf.effort },
    cache_control: { type: 'ephemeral' }, // caches the conversation so far for the next step of the answer
  };
  // If Claude declines on its safety rules, the API retries the same request on a suitable fallback model.
  if (model.fallbacks) { p.betas = ['server-side-fallback-2026-07-01']; p.fallbacks = 'default'; }
  return p;
}

// One answer: stream Claude's reply, run the tools it asks for, and repeat until it is done.
async function answer(ui, signal) {
  const usage = { cost: 0, searches: 0 }, price = (MODELS.find(x => x.id === conf.model) || MODELS[0]).price;
  let retries = 0;
  for (let step = 0; step < 14; step++) {
    ui.newSegment();
    const stream = getClient().beta.messages.stream(request(), { signal });
    let msg;
    try {
      for await (const ev of stream) {
        if (ev.type === 'content_block_start') {
          const b = ev.content_block;
          if (b.type === 'tool_use' || b.type === 'server_tool_use') ui.status(STATUS[b.name] || 'Working');
          else if (b.type === 'thinking') ui.status('Thinking');
          else if (b.type === 'text') ui.status(null);
        } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') ui.text(ev.delta.text);
      }
      msg = await stream.finalMessage();
      retries = 0;
    } catch (e) {
      // A dropped connection or a tool input that could not be read: try this step again (twice at most).
      if (e instanceof Anthropic.APIError || signal.aborted || retries++ >= 2) throw e;
      ui.discardSegment(); continue;
    }
    const u = msg.usage || {};
    usage.cost += ((u.input_tokens || 0) * price[0] + (u.output_tokens || 0) * price[1] + (u.cache_read_input_tokens || 0) * price[2] + (u.cache_creation_input_tokens || 0) * price[3]) / 1e6;
    usage.searches += u.server_tool_use?.web_search_requests || 0;
    const calls = msg.content.filter(b => b.type === 'tool_use');
    if (msg.stop_reason === 'max_tokens' && calls.length) { ui.note('The answer was cut off. Ask again, or ask for a shorter answer.'); break; }
    chat.history.push({ role: 'assistant', content: msg.content });
    if (msg.stop_reason === 'refusal') { ui.note('Claude declined to answer this.'); break; }
    if (msg.stop_reason === 'pause_turn') continue; // a long web search: let it carry on
    if (!calls.length) break;
    const results = await Promise.all(calls.map(async c => {
      const bad = checkInput(c.name, c.input);
      if (bad || !RUN[c.name]) return { type: 'tool_result', tool_use_id: c.id, is_error: true, content: bad || 'unknown tool' };
      try { return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(await RUN[c.name](c.input)) }; }
      catch (e) { return { type: 'tool_result', tool_use_id: c.id, is_error: true, content: e.message || String(e) }; }
    }));
    chat.history.push({ role: 'user', content: results });
  }
  return usage;
}

// ---------- Chat view ----------
const SUGGESTIONS = ['Injury concerns for tonight\'s games', 'Best value spots today, with the risks', 'Analyse the next NBA game in detail', 'How have the picks done so far, and where do they go wrong?'];

function md(src) {
  const inline = s => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const lines = String(src).replace(/\r/g, '').split('\n');
  let out = '', i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      const head = cells(l); i += 2; const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out += `<div class="scroll"><table class="mdt"><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else if (/^#{1,4}\s/.test(l)) { out += `<div class="mdh">${inline(l.replace(/^#+\s*/, ''))}</div>`; i++; }
    else if (/^\s*[-*•]\s+/.test(l)) { let li = ''; while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) li += `<li>${inline(lines[i++].replace(/^\s*[-*•]\s+/, ''))}</li>`; out += `<ul>${li}</ul>`; }
    else if (/^\s*\d+[.)]\s+/.test(l)) { let li = ''; while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) li += `<li>${inline(lines[i++].replace(/^\s*\d+[.)]\s+/, ''))}</li>`; out += `<ol>${li}</ol>`; }
    else if (/^\s*(---|\*\*\*)\s*$/.test(l)) { out += '<hr>'; i++; }
    else if (!l.trim()) i++;
    else { const p = []; while (i < lines.length && lines[i].trim() && !/^\s*(\||#{1,4}\s|[-*•]\s|\d+[.)]\s)/.test(lines[i])) p.push(inline(lines[i++])); out += `<p>${p.join('<br>')}</p>`; if (!p.length) i++; }
  }
  return out;
}

function save() {
  if (!writeJSON(CHAT_KEY, chat)) { // too big for this browser's storage: keep only what is shown
    writeJSON(CHAT_KEY, { history: [], shown: chat.shown.slice(-20), trimmed: true });
  }
}

// The assistant's face: an animated orb, its name, what it can do, and whether a key is set.
const ORB = (cls = '') => `<span class="orb ${cls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg></span>`;
const modelName = () => (MODELS.find(x => x.id === conf.model) || MODELS[0]).name.replace('Claude ', '');
function welcome() {
  return `<div class="card ai-hero">${ORB()}<div class="ai-name">Analyzer AI</div>
    <div class="ai-tag">Your match analyst. Ask in plain words${App.SpeechRec ? ', or tap the mic and talk' : ''}.</div>
    <div class="caps"><span>Model and odds</span><span>Injuries and line-ups</span><span>Form and rest</span>${conf.web ? '<span>Late news from the web</span>' : ''}<span>Pick history</span><span>Reads answers aloud</span></div>
    ${conf.key ? '' : '<div class="connect"><b>Not connected yet.</b> Add your Claude API key and it can answer. Until then you can look around and try the buttons below.<br><button class="go" data-settings style="margin-top:10px">Add key in Settings</button></div>'}</div>`;
}
function renderStatus() {
  const s = $('#aistat'); if (!s) return;
  s.className = 'aistat ' + (conf.key ? 'on' : 'off');
  s.innerHTML = conf.key ? `Connected<span class="hide-xs"> · ${esc(modelName())}</span>` : 'Not connected';
}
// Shown when something is sent before a key is set: kept on screen only, never sent anywhere.
let local = [];

function renderChat() {
  const box = $('#chat');
  renderStatus();
  const all = [...chat.shown, ...local];
  box.innerHTML = all.length ? all.map(bubble).join('') : welcome();
  if (!conf.key && all.length) box.insertAdjacentHTML('afterbegin', '<div class="connect" style="margin:0 0 12px"><b>Not connected yet.</b> <button class="lnk" data-settings>Add your key in Settings</button> to get answers.</div>');
  box.querySelectorAll('[data-settings]').forEach(b => b.addEventListener('click', openSettings));
  if (chat.trimmed) box.insertAdjacentHTML('afterbegin', '<p class="note">Older messages were too big to keep on this device, so the assistant starts this chat fresh.</p>');
  $('#sugs').innerHTML = all.length ? '' : SUGGESTIONS.map(s => `<button>${esc(s)}</button>`).join('');
  $('#sugs').querySelectorAll('button').forEach(b => b.addEventListener('click', () => send(b.textContent)));
  box.querySelectorAll('[data-say]').forEach(b => b.addEventListener('click', () => { unlockAudio(); say(chat.shown[+b.dataset.say]?.text || ''); }));
}
const bubble = (m, i) => m.role === 'user' ? `<div class="msg me">${esc(m.text)}</div>`
  : `<div class="msg ai"><div class="who">${ORB('sm')}Analyzer AI</div>${md(m.text || '')}${m.note ? `<p class="note">${esc(m.note)}</p>` : ''}<div class="mfoot">${m.cost != null ? `<span>About $${m.cost < 0.01 ? m.cost.toFixed(3) : m.cost.toFixed(2)}${m.searches ? ` · ${m.searches} web search${m.searches > 1 ? 'es' : ''}` : ''}</span>` : ''}${canSpeak() && m.text && !m.local ? `<button class="lnk" data-say="${i}">Read aloud</button>` : ''}</div></div>`;

async function send(text) {
  text = String(text || '').trim();
  if (!text || busy) return;
  if (!conf.key) {
    $('#askin').value = ''; autosize();
    local.push({ role: 'user', text }, { role: 'assistant', local: true, text: 'I am ready, but I cannot answer yet: there is no Claude API key on this phone. Tap the gear at the top, paste your key and press Save, then ask me again.' });
    renderChat(); stick(); return;
  }
  local = [];
  stopSpeaking(); if (conf.speak) unlockAudio(); // phones only play sound that a tap started
  const input = $('#askin'); input.value = ''; autosize();
  const now = new Date();
  chat.history.push({ role: 'user', content: `[${now.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}, time zone ${tz}]\n${text}` });
  chat.shown.push({ role: 'user', text });
  const me = { role: 'assistant', text: '' }; chat.shown.push(me);
  renderChat(); save();
  const box = $('#chat'), el = box.lastElementChild;
  el.innerHTML = `<div class="who">${ORB('sm live')}Analyzer AI</div><div class="typing"><i></i><i></i><i></i><span>Thinking</span></div><div class="body"></div>`;
  const body = el.querySelector('.body'), st = el.querySelector('.typing span');
  let segStart = 0, timer = 0;
  const paint = () => { timer = 0; const follow = nearBottom(); body.innerHTML = md(me.text); if (follow) stick(); };
  const ui = {
    newSegment: () => { segStart = me.text.length; if (me.text) me.text += '\n\n'; },
    discardSegment: () => { me.text = me.text.slice(0, segStart); paint(); },
    text: d => { me.text += d; if (!timer) timer = setTimeout(paint, 60); },
    status: s => { el.querySelector('.typing').style.display = s ? '' : 'none'; if (s) st.textContent = s; },
    note: s => { me.note = s; },
  };
  busy = new AbortController(); setBusy(true);
  try {
    const u = await answer(ui, busy.signal);
    me.cost = u.cost; me.searches = u.searches;
  } catch (e) {
    me.note = errorText(e);
  } finally {
    busy = null; setBusy(false);
    me.text = me.text.trim();
    if (!me.text && !me.note) me.note = 'No answer came back. Try again.';
    save(); renderChat(); stick();
    if (conf.speak && me.text) say(me.text);
  }
}
function errorText(e) {
  if (e instanceof Anthropic.APIUserAbortError || e?.name === 'AbortError') return 'Stopped.';
  if (e instanceof NeedKey) return 'Add your Claude API key in Settings first.';
  if (e instanceof Anthropic.AuthenticationError) return 'Your API key was not accepted. Check it in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return `Your key cannot use this: ${e.message}`;
  if (e instanceof Anthropic.NotFoundError) return 'That model is not available on your account. Pick another one in Settings.';
  if (e instanceof Anthropic.RateLimitError) return 'Too many requests for your account right now. Wait a minute and try again.';
  if (e instanceof Anthropic.BadRequestError) return `Claude could not take this request: ${e.message}${conf.web ? ' If it mentions web search, turn web search off in Settings.' : ''}`;
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach Claude. Check your connection and try again.';
  if (e instanceof Anthropic.APIError) return `Claude returned an error (${e.status}): ${e.message}`;
  return `Something went wrong: ${e?.message || e}`;
}
const stick = () => { if (App.CUR() === 'ask') window.scrollTo(0, document.body.scrollHeight); };
const nearBottom = () => window.innerHeight + window.scrollY >= document.body.scrollHeight - 220;
function setBusy(on) { $('#send').textContent = on ? 'Stop' : 'Send'; $('#send').classList.toggle('stop', on); }

// ---------- Voice ----------
// Two voices: this phone's own (free) or a Google Cloud voice (more natural; needs the user's Google
// Cloud key with the Text-to-Speech API turned on). If the Google voice fails, the phone's is used.
const GTTS = 'https://texttospeech.googleapis.com/v1/';
const player = new Audio();
let speakJob = 0;
const canSpeak = () => 'speechSynthesis' in window || (conf.voice === 'google' && conf.gkey && conf.gvoice);
// A tiny silent sound played on a tap: phones then allow the answer's audio to play later.
const SILENT = (() => {
  const n = 800, b = new ArrayBuffer(44 + n), v = new DataView(b), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  let s = ''; new Uint8Array(b).forEach(x => { s += String.fromCharCode(x); }); return 'data:audio/wav;base64,' + btoa(s);
})();
function unlockAudio() {
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  player.src = SILENT; player.play().catch(() => {});
}
function stopSpeaking() { speakJob++; player.pause(); if ('speechSynthesis' in window) speechSynthesis.cancel(); }
// The answer as plain spoken text: tables read row by row.
function plain(text) {
  const d = document.createElement('div'); d.innerHTML = md(text);
  d.querySelectorAll('table').forEach(t => { t.outerHTML = [...t.rows].map(r => [...r.cells].map(c => c.textContent).join(', ')).join('. ') + '. '; });
  return d.textContent.replace(/\s+/g, ' ').trim().slice(0, 6000);
}
// Google takes up to 5,000 bytes a request: send the answer in pieces, cut at sentence ends.
function pieces(t, max = 1500) {
  const out = []; let cur = '';
  for (const s of t.match(/[^.!?]+[.!?]*\s*/g) || [t]) { if (cur && (cur + s).length > max) { out.push(cur); cur = ''; } cur += s.slice(0, max); }
  if (cur.trim()) out.push(cur);
  return out;
}
async function googleAudio(text, key, voice, lang) {
  const r = await fetch(GTTS + 'text:synthesize', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
    body: JSON.stringify({ input: { text }, voice: { languageCode: lang, name: voice }, audioConfig: { audioEncoding: 'MP3' } }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.audioContent) throw new Error(j.error?.message || `Google voice error ${r.status}`);
  return 'data:audio/mp3;base64,' + j.audioContent;
}
async function googleSpeak(text, job, key = conf.gkey, voice = conf.gvoice, lang = conf.glang) {
  for (const p of pieces(text)) {
    const src = await googleAudio(p, key, voice, lang);
    if (job !== speakJob) return;
    player.src = src;
    await player.play();
    await new Promise(res => { player.onended = res; player.onpause = res; });
    if (job !== speakJob) return;
  }
}
async function say(text) {
  if (!text) return;
  stopSpeaking(); const job = speakJob, t = plain(text);
  if (conf.voice === 'google' && conf.gkey && conf.gvoice) {
    try { await googleSpeak(t, job); return; } catch (e) { if (job !== speakJob) return; App.toast?.('Google voice did not work (' + e.message + '), so the phone voice is reading it.'); }
  }
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(t); u.lang = navigator.language || 'en-GB';
  speechSynthesis.speak(u);
}
function listen() {
  const SR = App.SpeechRec; if (!SR || busy) return;
  const r = new SR(), input = $('#askin'), mic = $('#mic');
  r.lang = navigator.language || 'en-GB'; r.interimResults = true;
  r.onresult = e => { input.value = [...e.results].map(x => x[0].transcript).join(''); autosize(); };
  r.onerror = () => mic.classList.remove('on');
  r.onend = () => { mic.classList.remove('on'); if (input.value.trim()) send(input.value); };
  stopSpeaking();
  mic.classList.add('on'); r.start();
}
function autosize() { const t = $('#askin'); t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight) + 'px'; t.style.overflowY = t.scrollHeight > 140 ? 'auto' : 'hidden'; }

// ---------- Settings ----------
function openSettings() {
  const d = $('#settings');
  $('#s-key').value = conf.key; $('#s-key').type = 'password';
  $('#s-model').innerHTML = MODELS.map(m => `<option value="${m.id}" ${m.id === conf.model ? 'selected' : ''}>${m.name} · ${m.note}</option>`).join('');
  $('#s-effort').value = conf.effort; $('#s-web').checked = conf.web; $('#s-speak').checked = conf.speak;
  $('#s-voice').value = conf.voice; $('#s-gkey').value = conf.gkey; $('#s-gkey').type = 'password';
  fillVoices(GVOICES.length ? GVOICES : conf.gvoice ? [{ name: conf.gvoice, languageCodes: [conf.glang], ssmlGender: '' }] : [], conf.gvoice);
  $('#s-test').textContent = ''; $('#s-gtest').textContent = ''; showVoiceBox(); d.showModal();
}
function saveSettings() {
  const gv = $('#s-gvoice').value, opt = $('#s-gvoice').selectedOptions[0];
  conf = { key: $('#s-key').value.trim(), model: $('#s-model').value, effort: $('#s-effort').value, web: $('#s-web').checked, speak: $('#s-speak').checked,
    voice: $('#s-voice').value, gkey: $('#s-gkey').value.trim(), gvoice: gv, glang: gv ? opt?.dataset.lang || gv.split('-').slice(0, 2).join('-') : '' };
  writeJSON(SETTINGS_KEY, conf); client = null; renderChat();
}
const showVoiceBox = () => { $('#s-gbox').style.display = $('#s-voice').value === 'google' ? '' : 'none'; };
// Google's English voices, best first: the newest natural ones, then Neural2 and WaveNet, then the basic ones.
let GVOICES = [];
const ACCENT = { 'en-GB': 'British', 'en-US': 'American', 'en-AU': 'Australian', 'en-IN': 'Indian', 'en-NG': 'Nigerian', 'en-ZA': 'South African', 'en-IE': 'Irish', 'en-CA': 'Canadian' };
const rank = n => (/Chirp3|Chirp-HD/.test(n) ? 0 : /Studio/.test(n) ? 1 : /Neural2/.test(n) ? 2 : /Wavenet/.test(n) ? 3 : /News|Polyglot/.test(n) ? 4 : 5);
function fillVoices(list, pick) {
  $('#s-gvoice').innerHTML = list.length ? list.map(v => { const lang = v.languageCodes?.[0] || ''; return `<option value="${esc(v.name)}" data-lang="${esc(lang)}" ${v.name === pick ? 'selected' : ''}>${esc(v.name)}${ACCENT[lang] ? ' · ' + ACCENT[lang] : ''}${v.ssmlGender ? ' · ' + v.ssmlGender.toLowerCase() : ''}</option>`; }).join('') : '<option value="">Paste your Google key, then Load voices</option>';
}
async function loadVoices() {
  const out = $('#s-gtest'), key = $('#s-gkey').value.trim();
  if (!key) { out.textContent = 'Paste your Google Cloud key first.'; return; }
  out.textContent = 'Loading voices…';
  try {
    const r = await fetch(GTTS + 'voices', { headers: { 'X-Goog-Api-Key': key } }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message || `error ${r.status}`);
    GVOICES = (j.voices || []).filter(v => v.languageCodes?.some(l => l.startsWith('en-'))).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
    const keep = $('#s-gvoice').value;
    fillVoices(GVOICES, GVOICES.some(v => v.name === keep) ? keep : GVOICES[0]?.name);
    out.textContent = GVOICES.length ? `The key works: ${GVOICES.length} English voices. Pick one and play a sample.` : 'The key works, but no English voices came back.';
  } catch (e) { out.textContent = 'Google said: ' + e.message; }
}
async function playSample() {
  const out = $('#s-gtest'), key = $('#s-gkey').value.trim(), v = $('#s-gvoice').value, lang = $('#s-gvoice').selectedOptions[0]?.dataset.lang;
  if (!key || !v) { out.textContent = 'Paste your Google key and load the voices first.'; return; }
  unlockAudio(); stopSpeaking(); const job = speakJob;
  out.textContent = 'Playing…';
  try { await googleSpeak('Hi, I am your match analyst. Ask me about any game, and I will tell you who is missing, what the numbers say, and where the value is.', job, key, v, lang || v.split('-').slice(0, 2).join('-')); out.textContent = ''; }
  catch (e) { out.textContent = 'Google said: ' + e.message; }
}
async function testKey() {
  const out = $('#s-test'), key = $('#s-key').value.trim();
  if (!key) { out.textContent = 'Paste a key first.'; return; }
  out.textContent = 'Checking…';
  try {
    const c = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 0 });
    const page = await c.models.list({ limit: 100 }), ids = page.data.map(m => m.id), want = $('#s-model').value;
    out.textContent = ids.includes(want) ? 'The key works and can use this model.' : `The key works, but this model is not on your account. Available: ${ids.slice(0, 6).join(', ')}.`;
  } catch (e) { out.textContent = e instanceof Anthropic.AuthenticationError ? 'This key was not accepted.' : errorText(e); }
}

// ---------- Wiring ----------
function init() {
  $('#gear').addEventListener('click', openSettings);
  $('#s-save').addEventListener('click', e => { e.preventDefault(); saveSettings(); $('#settings').close(); });
  $('#s-close').addEventListener('click', e => { e.preventDefault(); $('#settings').close(); });
  $('#s-test-btn').addEventListener('click', e => { e.preventDefault(); testKey(); });
  $('#s-show').addEventListener('click', e => { e.preventDefault(); const k = $('#s-key'); k.type = k.type === 'password' ? 'text' : 'password'; });
  $('#s-remove').addEventListener('click', e => { e.preventDefault(); $('#s-key').value = ''; saveSettings(); $('#s-test').textContent = 'Claude key removed from this device.'; });
  $('#s-voice').addEventListener('change', showVoiceBox);
  $('#s-gshow').addEventListener('click', e => { e.preventDefault(); const k = $('#s-gkey'); k.type = k.type === 'password' ? 'text' : 'password'; });
  $('#s-gload').addEventListener('click', e => { e.preventDefault(); loadVoices(); });
  $('#s-gplay').addEventListener('click', e => { e.preventDefault(); playSample(); });
  $('#s-gremove').addEventListener('click', e => { e.preventDefault(); $('#s-gkey').value = ''; GVOICES = []; fillVoices([], ''); $('#s-voice').value = 'phone'; showVoiceBox(); saveSettings(); $('#s-test').textContent = 'Google key removed; the phone voice is used.'; });
  $('#askform').addEventListener('submit', e => { e.preventDefault(); if (busy) busy.abort(); else send($('#askin').value); });
  $('#askin').addEventListener('input', autosize);
  $('#askin').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !/Mobi|Android/i.test(navigator.userAgent)) { e.preventDefault(); $('#askform').requestSubmit(); } });
  $('#newchat').addEventListener('click', () => { if (busy) busy.abort(); stopSpeaking(); chat = { history: [], shown: [] }; local = []; save(); renderChat(); });
  if (App.SpeechRec) $('#mic').addEventListener('click', listen); else $('#mic').style.display = 'none';
  renderChat();
}
window.Ask = {
  shown: () => { renderChat(); stick(); },
  // From a match page: ask about that match.
  about: (c, id, title) => { App.showView('ask', true); send(`Analyse ${title} in detail: who is missing, form, the model against the bookmaker, the best picks with their risks, and any late news. [competition: ${c}, match_id: ${id}]`); },
  openSettings,
  _tools: RUN, // for checking the tools from the browser console
};
init();
