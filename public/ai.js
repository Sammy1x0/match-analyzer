// Ask: an AI assistant inside the site. It answers from the site's own data (fixtures, the model's
// analysis of any match with live prices, injuries and line-ups, today's team news, the pick history,
// the backtest) through tools that run here in the browser. The "brain" is the user's choice: Claude
// (Anthropic's SDK, with web search), or ChatGPT, Gemini, Grok, DeepSeek, Mistral, Groq, OpenRouter,
// Together, Perplexity or any other service that speaks the OpenAI-style chat format. Answers can be
// read out by the phone's own voice or by Google Cloud, OpenAI or ElevenLabs voices.
// Every key is the user's own, added in Settings. Keys are kept only in this browser (localStorage),
// each sent only to its own service, and never in the site's files.
import Anthropic from 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.15.0/+esm';

const App = window.App;
const { esc } = App;
const SETTINGS_KEY = 'match-analyzer-ai-settings-v2', OLD_SETTINGS = 'match-analyzer-ai-settings-v1', CHAT_KEY = 'match-analyzer-ai-chat-v1';
// Prices per million tokens [input, output, cache read, cache write], for the cost estimate under answers.
const MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Most thorough analysis', price: [4, 20, 0.2, 5], fallbacks: true },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'Faster, about half the price', price: [2, 10, 0.1, 2.5], fallbacks: true },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Cheapest, shorter answers', price: [0.1, 0.5, 0.01, 0.125], fallbacks: false },
];
// The brains that can be added. claude runs through Anthropic's SDK; all the others share the
// OpenAI-style chat format (base address + /chat/completions, with function tools).
const BRAINS = {
  claude: { label: 'Claude (Anthropic)', short: 'Claude', keys: 'platform.claude.com', note: 'Add credits under Billing first.' },
  openai: { label: 'ChatGPT (OpenAI)', short: 'ChatGPT', base: 'https://api.openai.com/v1', keys: 'platform.openai.com', note: 'API keys are separate from a ChatGPT subscription and need credits.' },
  gemini: { label: 'Gemini (Google)', short: 'Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', keys: 'aistudio.google.com', note: 'Has a free tier.' },
  openrouter: { label: 'OpenRouter (hundreds of models, one key)', short: 'OpenRouter', base: 'https://openrouter.ai/api/v1', keys: 'openrouter.ai' },
  xai: { label: 'Grok (xAI)', short: 'Grok', base: 'https://api.x.ai/v1', keys: 'console.x.ai' },
  deepseek: { label: 'DeepSeek', short: 'DeepSeek', base: 'https://api.deepseek.com', keys: 'platform.deepseek.com' },
  mistral: { label: 'Mistral', short: 'Mistral', base: 'https://api.mistral.ai/v1', keys: 'console.mistral.ai' },
  groq: { label: 'Groq (very fast open models)', short: 'Groq', base: 'https://api.groq.com/openai/v1', keys: 'console.groq.com' },
  together: { label: 'Together AI', short: 'Together', base: 'https://api.together.xyz/v1', keys: 'together.ai' },
  perplexity: { label: 'Perplexity (searches the web itself)', short: 'Perplexity', base: 'https://api.perplexity.ai', keys: 'perplexity.ai', noTools: true },
  other: { label: 'Other (any OpenAI-compatible service)', short: 'Custom', keys: '', note: 'Type the service\'s address, your key and a model name.' },
};
const VOICES = {
  google: { label: 'Google Cloud voices', short: 'Google', keys: 'console.cloud.google.com', note: 'Turn on the Cloud Text-to-Speech API (it needs billing set up), then APIs & Services, Credentials, Create API key.' },
  openai: { label: 'OpenAI voices', short: 'OpenAI', keys: 'platform.openai.com', note: 'The same key as ChatGPT in the API works.' },
  elevenlabs: { label: 'ElevenLabs voices (very natural)', short: 'ElevenLabs', keys: 'elevenlabs.io', note: 'Profile, API keys. Has a free tier.' },
};
const readJSON = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const uid = () => Math.random().toString(36).slice(2, 10);
// Settings: the brains and voices added, which one is in use, and whether answers are read out.
// Settings saved by the earlier version (one Claude key, one Google voice) are carried over.
function loadConf() {
  const c = readJSON(SETTINGS_KEY);
  if (c && Array.isArray(c.brains) && Array.isArray(c.voices)) return c;
  const old = readJSON(OLD_SETTINGS) || {}, out = { brains: [], brain: null, voices: [], voice: 'phone', speak: !!old.speak };
  if (old.key) { const b = { id: uid(), provider: 'claude', key: old.key, model: old.model || 'claude-opus-5-5', effort: old.effort || 'medium', web: old.web !== false }; out.brains.push(b); out.brain = b.id; }
  if (old.gkey && old.gvoice) { const v = { id: uid(), provider: 'google', key: old.gkey, voice: old.gvoice, lang: old.glang, label: old.gvoice }; out.voices.push(v); if (old.voice === 'google') out.voice = v.id; }
  return out;
}
let conf = loadConf();
const saveConf = () => { writeJSON(SETTINGS_KEY, conf); try { localStorage.removeItem(OLD_SETTINGS); } catch { /* blocked storage */ } };
if (!readJSON(SETTINGS_KEY) && readJSON(OLD_SETTINGS)) saveConf(); // keep the carried-over settings
const activeBrain = () => conf.brains.find(b => b.id === conf.brain) || null;
const activeVoice = () => conf.voices.find(v => v.id === conf.voice) || null;
// history: the conversation exactly as sent to the brain in use (brainId), only ever appended to.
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

// ---------- Brains ----------
class NeedKey extends Error {}
// An error from one of the other services (not Claude), with its HTTP status and the service's name.
class ServiceError extends Error { constructor(status, message, who) { super(message); this.status = status; this.who = who; } }
// The readable part of a service's error reply.
const errBody = async r => {
  const t = await r.text().catch(() => '');
  try {
    const j = JSON.parse(t), e = Array.isArray(j) ? j[0]?.error : j.error;
    return (typeof e === 'string' ? e : e?.message) || (typeof j.detail === 'string' ? j.detail : j.detail?.message) || j.message || t.slice(0, 200);
  } catch { return t.slice(0, 200) || r.statusText; }
};
const shortName = b => (b.provider === 'other' && b.name) || BRAINS[b.provider]?.short || 'AI';
const modelLabel = b => (b.provider === 'claude' ? (MODELS.find(m => m.id === b.model)?.name || b.model).replace('Claude ', '') : b.model || '');
const brainLabel = b => `${shortName(b)}${modelLabel(b) ? ' · ' + modelLabel(b) : ''}`;

// Claude: Anthropic's SDK, with the site's tools, web search and the refusal fallback.
let client = null;
const claudeClient = b => {
  if (!client || client._key !== b.key) { client = new Anthropic({ apiKey: b.key, dangerouslyAllowBrowser: true }); client._key = b.key; }
  return client;
};
function claudeRequest(b) {
  const model = MODELS.find(x => x.id === b.model) || MODELS[0];
  const p = {
    model: model.id, max_tokens: 32000, system: SYSTEM, messages: chat.history,
    tools: b.web !== false ? [...TOOLS, WEB_SEARCH] : TOOLS, output_config: { effort: b.effort || 'medium' },
    cache_control: { type: 'ephemeral' }, // caches the conversation so far for the next step of the answer
  };
  // If Claude declines on its safety rules, the API retries the same request on a suitable fallback model.
  if (model.fallbacks) { p.betas = ['server-side-fallback-2026-07-01']; p.fallbacks = 'default'; }
  return p;
}
// One answer from Claude: stream the reply, run the tools it asks for, and repeat until it is done.
async function answerClaude(ui, signal, b) {
  const usage = { cost: 0, searches: 0 }, price = (MODELS.find(x => x.id === b.model) || MODELS[0]).price;
  let retries = 0;
  for (let step = 0; step < 14; step++) {
    ui.newSegment();
    const stream = claudeClient(b).beta.messages.stream(claudeRequest(b), { signal });
    let msg;
    try {
      for await (const ev of stream) {
        if (ev.type === 'content_block_start') {
          const c = ev.content_block;
          if (c.type === 'tool_use' || c.type === 'server_tool_use') ui.status(STATUS[c.name] || 'Working');
          else if (c.type === 'thinking') ui.status('Thinking');
          else if (c.type === 'text') ui.status(null);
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
    const calls = msg.content.filter(c => c.type === 'tool_use');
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

// Every other brain: the OpenAI-style chat format (chat/completions with function tools), which
// ChatGPT, Gemini, Grok, DeepSeek, Mistral, Groq, OpenRouter, Together and many more accept.
const baseOf = b => (b.base || BRAINS[b.provider]?.base || '').trim().replace(/\/+$/, '');
const plainSchema = s => JSON.parse(JSON.stringify(s, (k, v) => (k === 'additionalProperties' ? undefined : v))); // some services reject this key
const OTOOLS = TOOLS.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: plainSchema(t.input_schema) } }));
async function compatFetch(b, path, body, signal) {
  const r = await fetch(baseOf(b) + path, {
    method: body ? 'POST' : 'GET', signal,
    headers: { Authorization: 'Bearer ' + String(b.key).trim(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new ServiceError(r.status, await errBody(r), shortName(b));
  return r;
}
// Deep-merge streamed extra_content chunks (extra_content.google.thought_signature).
function mergeExtra(a, b) {
  if (!a) return JSON.parse(JSON.stringify(b));
  for (const k of Object.keys(b)) a[k] = b[k] && typeof b[k] === 'object' ? mergeExtra(a[k] && typeof a[k] === 'object' ? a[k] : null, b[k]) : b[k];
  return a;
}
// Gemini rejects (HTTP 400) a function call without its signature. Rounds saved before signatures were kept
// cannot be repaired (a signature is never faked), so those tool rounds are left out of what is sent.
function geminiSafe(h) {
  const out = [];
  for (let i = 0; i < h.length; i++) {
    const m = h[i];
    if (m.role === 'assistant' && m.tool_calls?.length && !m.tool_calls[0].extra_content?.google?.thought_signature) {
      while (h[i + 1]?.role === 'tool') i++;
      if (m.content) out.push({ role: 'assistant', content: m.content });
      continue;
    }
    out.push(m);
  }
  return out;
}
// For a brain that cannot use tools: the site's data as of now, added to its instructions.
async function snapshot() {
  const parts = [`Team news and leans for the next 24 hours: ${JSON.stringify(teamNews({}))}`, `Upcoming fixtures: ${JSON.stringify(listFixtures({}).fixtures)}`];
  try { parts.push(`Pick history: ${JSON.stringify(await pickHistory({ limit: 10 }))}`); } catch { /* no history file yet */ }
  return `You cannot call tools with this service, so here is the site's data as of now (the tools above are not available):\n${parts.join('\n\n')}`;
}
async function answerCompat(ui, signal, b) {
  const useTools = b.tools !== false && !BRAINS[b.provider]?.noTools;
  const system = SYSTEM + (useTools ? '' : '\n\n' + await snapshot());
  const seen = new Map(); // identical tool calls in one answer run once; repeats are refused
  const withTimeout = (fn, ms = 60000) => {
    const ac = new AbortController(); let timedOut = false;
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let t = setTimeout(() => { timedOut = true; ac.abort(); }, ms);
    const bump = () => { clearTimeout(t); t = setTimeout(() => { timedOut = true; ac.abort(); }, ms); };
    return fn(ac.signal, bump).catch(e => {
      if (timedOut) { const err = new Error('Timed out'); err.name = 'TimeoutError'; throw err; }
      throw e;
    }).finally(() => { clearTimeout(t); signal?.removeEventListener('abort', onAbort); });
  };
  for (let step = 0; step < 14; step++) {
    ui.newSegment(); ui.status('Thinking');
    const body = { model: b.model, stream: true, messages: [{ role: 'system', content: system }, ...(b.provider === 'gemini' ? geminiSafe(chat.history) : chat.history)] };
    if (b.provider === 'gemini' && /gemini-(2\.5|3|4)/i.test(b.model || '')) body.reasoning_effort = b.effort || 'low';
    if (useTools) body.tools = OTOOLS;
    let text = '', finish = null, msgExtra = null; const calls = [];
    const take = j => {
      if (j.error) throw new ServiceError(0, j.error.message || JSON.stringify(j.error), shortName(b));
      const ch = j.choices?.[0]; if (!ch) return;
      const d = ch.delta || ch.message || {};
      if (typeof d.content === 'string' && d.content) { if (!text) ui.status(null); text += d.content; ui.text(d.content); }
      for (const tc of d.tool_calls || []) {
        const k = tc.index ?? calls.length, c = (calls[k] ||= { id: '', name: '', args: '' });
        if (tc.id) c.id = tc.id;
        if (tc.extra_content) c.extra = mergeExtra(c.extra, tc.extra_content); // Google's thought_signature: sent back untouched
        if (tc.function?.name && !c.name) { c.name = tc.function.name; ui.status(STATUS[c.name] || 'Working'); }
        if (tc.function?.arguments) c.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
      }
      if (d.extra_content) msgExtra = mergeExtra(msgExtra, d.extra_content);
      if (ch.finish_reason) finish = ch.finish_reason;
    };
    for (let attempt = 0; ; attempt++) {
      text = ''; finish = null; msgExtra = null; calls.length = 0;
      try {
        await withTimeout(async (reqSig, bump) => {
          const r = await compatFetch(b, '/chat/completions', body, reqSig);
          bump();
          if (/json/.test(r.headers.get('content-type') || '')) { take(await r.json()); return; } // a service that ignored stream: true
          const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '';
          const line = l => { l = l.trim(); if (!l.startsWith('data:')) return; const d = l.slice(5).trim(); if (!d || d === '[DONE]') return; let j; try { j = JSON.parse(d); } catch { return; } take(j); };
          for (;;) { const { value, done } = await reader.read(); if (done) break; bump(); buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); } }
          line(buf);
        });
        break;
      } catch (e) {
        const retryable = !signal?.aborted && ((e instanceof ServiceError && (e.status === 502 || e.status === 503)) || e instanceof TypeError);
        if (!retryable || attempt >= 2) throw e;
        ui.discardSegment(); ui.status('Retrying');
        await new Promise(r => setTimeout(r, 1500));
        if (signal?.aborted) throw e;
        ui.status('Thinking');
      }
    }
    const list = calls.filter(c => c && c.name).map((c, n) => ({ id: c.id || `call${step}x${n}`, type: 'function', function: { name: c.name, arguments: c.args || '{}' }, ...(c.extra ? { extra_content: c.extra } : {}) }));
    chat.history.push({ role: 'assistant', content: text, ...(list.length ? { tool_calls: list } : {}), ...(msgExtra ? { extra_content: msgExtra } : {}) });
    if (!list.length) { if (finish === 'length') ui.note('The answer was cut off. Ask for a shorter answer.'); break; }
    const results = await Promise.all(list.map(async c => {
      let input = null;
      try { input = JSON.parse(c.function.arguments); } catch { /* reported below */ }
      const bad = input === null ? 'the tool input was not valid JSON' : checkInput(c.function.name, input);
      if (bad || !RUN[c.function.name]) return { role: 'tool', tool_call_id: c.id, content: 'Error: ' + (bad || 'unknown tool') };
      const key = c.function.name + JSON.stringify(input);
      if (seen.has(key)) return { role: 'tool', tool_call_id: c.id, content: 'Duplicate call: this exact result was already returned above. Use it, or answer with what is known; do not call it again.' };
      seen.set(key, 1);
      try { return { role: 'tool', tool_call_id: c.id, content: JSON.stringify(await RUN[c.function.name](input)) }; }
      catch (e) { return { role: 'tool', tool_call_id: c.id, content: 'Error: ' + (e.message || e) }; }
    }));
    chat.history.push(...results);
  }
  return { cost: null, searches: 0 };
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

// The assistant's face: an animated orb, its name, what it can do, and which brain is connected.
const ORB = (cls = '') => `<span class="orb ${cls}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg></span>`;
const searchesWeb = b => (b?.provider === 'claude' && b.web !== false) || b?.provider === 'perplexity';
function welcome() {
  const b = activeBrain();
  return `<div class="card ai-hero">${ORB()}<div class="ai-name">Analyzer AI</div>
    <div class="ai-tag">Your match analyst. Ask in plain words${App.SpeechRec ? ', or tap the mic and talk' : ''}.</div>
    <div class="caps"><span>Model and odds</span><span>Injuries and line-ups</span><span>Form and rest</span>${searchesWeb(b) ? '<span>Late news from the web</span>' : ''}<span>Pick history</span><span>Reads answers aloud</span></div>
    ${b ? `<p class="note" style="margin:14px 0 0">Brain: <b style="color:var(--text)">${esc(brainLabel(b))}</b>. Change it in Settings.</p>` : '<div class="connect"><b>Not connected yet.</b> Add a brain (Claude, ChatGPT, Gemini or another) with your own key and it can answer. Until then you can look around and try the buttons below.<br><button class="go" data-settings style="margin-top:10px">Add a brain in Settings</button></div>'}</div>`;
}
function renderStatus() {
  const s = $('#aistat'); if (!s) return;
  const b = activeBrain();
  s.className = 'aistat ' + (b ? 'on' : 'off');
  s.innerHTML = b ? `${esc(shortName(b))}<span class="hide-xs"> · connected</span>` : 'Not connected';
}
// Shown when something is sent before a brain is added: kept on screen only, never sent anywhere.
let local = [];

function renderChat() {
  const box = $('#chat');
  renderStatus();
  const all = [...chat.shown, ...local];
  box.innerHTML = all.length ? all.map(bubble).join('') : welcome();
  if (!activeBrain() && all.length) box.insertAdjacentHTML('afterbegin', '<div class="connect" style="margin:0 0 12px"><b>Not connected yet.</b> <button class="lnk" data-settings>Add a brain in Settings</button> to get answers.</div>');
  box.querySelectorAll('[data-settings]').forEach(el => el.addEventListener('click', openSettings));
  if (chat.trimmed) box.insertAdjacentHTML('afterbegin', '<p class="note">Older messages were too big to keep on this device, so the assistant starts this chat fresh.</p>');
  $('#sugs').innerHTML = all.length ? '' : SUGGESTIONS.map(s => `<button>${esc(s)}</button>`).join('');
  $('#sugs').querySelectorAll('button').forEach(el => el.addEventListener('click', () => send(el.textContent)));
  box.querySelectorAll('[data-say]').forEach(el => el.addEventListener('click', () => { unlockAudio(); say(chat.shown[+el.dataset.say]?.text || ''); }));
}
const bubble = (m, i) => m.role === 'user' ? `<div class="msg me">${esc(m.text)}</div>`
  : `<div class="msg ai"><div class="who">${ORB('sm')}Analyzer AI${m.by ? `<span class="by">${esc(m.by)}</span>` : ''}</div>${md(m.text || '')}${m.note ? `<p class="note">${esc(m.note)}</p>` : ''}<div class="mfoot"><span>${m.cost != null ? `About $${m.cost < 0.01 ? m.cost.toFixed(3) : m.cost.toFixed(2)}${m.searches ? ` · ${m.searches} web search${m.searches > 1 ? 'es' : ''}` : ''}` : ''}</span>${canSpeak() && m.text && !m.local ? `<button class="lnk" data-say="${i}">Read aloud</button>` : ''}</div></div>`;

// The conversation so far as plain text, for a brain that did not see it (after switching brains).
const transcript = () => chat.shown.filter(m => !m.local && m.text).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }));

async function send(text) {
  text = String(text || '').trim();
  if (!text || busy) return;
  const b = activeBrain();
  if (!b) {
    $('#askin').value = ''; autosize();
    local.push({ role: 'user', text }, { role: 'assistant', local: true, text: 'I am ready, but there is no brain on this phone yet. Tap the gear at the top, then "+ Add a brain" (Claude, ChatGPT, Gemini or another) and paste its key, then ask me again.' });
    renderChat(); stick(); return;
  }
  local = [];
  stopSpeaking(); if (conf.speak) unlockAudio(); // phones only play sound that a tap started
  const input = $('#askin'); input.value = ''; autosize();
  if (chat.brainId !== b.id) { chat.history = transcript(); chat.brainId = b.id; } // each brain keeps the conversation in its own format
  const now = new Date();
  chat.history.push({ role: 'user', content: `[${now.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}, time zone ${tz}]\n${text}` });
  chat.shown.push({ role: 'user', text });
  const me = { role: 'assistant', text: '', by: brainLabel(b) }; chat.shown.push(me);
  renderChat(); save();
  const box = $('#chat'), el = box.lastElementChild;
  el.innerHTML = `<div class="who">${ORB('sm live')}Analyzer AI<span class="by">${esc(me.by)}</span></div><div class="typing"><i></i><i></i><i></i><span>Thinking</span></div><div class="body"></div>`;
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
    const u = await (b.provider === 'claude' ? answerClaude : answerCompat)(ui, busy.signal, b);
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
  if (e?.name === 'TimeoutError') return 'Timed out waiting for a reply. Check your connection, or use Quick thinking / a Flash model in Settings.';
  if (e instanceof Anthropic.APIUserAbortError || e?.name === 'AbortError') return 'Stopped.';
  if (e instanceof NeedKey) return 'Add a brain in Settings first.';
  if (e instanceof ServiceError) {
    const who = e.who || 'The service';
    if (e.status === 401 || e.status === 403) return `${who} did not accept the key (${e.message}). Check it in Settings.`;
    if (e.status === 404) return `${who} could not find that model or address (${e.message}). Pick another model in Settings.`;
    if (e.status === 429) return `${who} says too many requests, or no credit left: ${e.message}`;
    return `${who} returned an error${e.status ? ` (${e.status})` : ''}: ${e.message}`;
  }
  if (e instanceof Anthropic.AuthenticationError) return 'Claude did not accept the key. Check it in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return `The Claude key cannot use this: ${e.message}`;
  if (e instanceof Anthropic.NotFoundError) return 'That Claude model is not available on your account. Pick another one in Settings.';
  if (e instanceof Anthropic.RateLimitError) return 'Too many requests for your Claude account right now. Wait a minute and try again.';
  if (e instanceof Anthropic.BadRequestError) return `Claude could not take this request: ${e.message}${activeBrain()?.web !== false ? ' If it mentions web search, turn web search off for this brain in Settings.' : ''}`;
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach Claude. Check your connection and try again.';
  if (e instanceof Anthropic.APIError) return `Claude returned an error (${e.status}): ${e.message}`;
  if (e instanceof TypeError) return `Could not reach the service (${e.message}). Check your connection, or the address for a custom service.`;
  return `Something went wrong: ${e?.message || e}`;
}
const stick = () => { if (App.CUR() === 'ask') window.scrollTo(0, document.body.scrollHeight); };
const nearBottom = () => window.innerHeight + window.scrollY >= document.body.scrollHeight - 220;
function setBusy(on) { $('#send').textContent = on ? 'Stop' : 'Send'; $('#send').classList.toggle('stop', on); }

// ---------- Voice ----------
// This phone's own voice (free), or a voice service with the user's key: Google Cloud, OpenAI or
// ElevenLabs. If a service's voice fails, the phone's voice reads the answer instead.
const GTTS = 'https://texttospeech.googleapis.com/v1/';
const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer', 'ash', 'coral', 'sage', 'ballad', 'verse'];
const VOICE_SAMPLE = 'Hi, I am your match analyst. Ask me about any game, and I will tell you who is missing, what the numbers say, and where the value is.';
const ACCENT = { 'en-GB': 'British', 'en-US': 'American', 'en-AU': 'Australian', 'en-IN': 'Indian', 'en-NG': 'Nigerian', 'en-ZA': 'South African', 'en-IE': 'Irish', 'en-CA': 'Canadian' };
const rank = n => (/Chirp3|Chirp-HD/.test(n) ? 0 : /Studio/.test(n) ? 1 : /Neural2/.test(n) ? 2 : /Wavenet/.test(n) ? 3 : /News|Polyglot/.test(n) ? 4 : 5);
const player = new Audio();
let speakJob = 0;
const canSpeak = () => 'speechSynthesis' in window || !!activeVoice();
// A tiny silent sound played on a tap: phones then allow the answer's audio to play later.
const SILENT = (() => {
  const n = 800, buf = new ArrayBuffer(44 + n), v = new DataView(buf), w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  let s = ''; new Uint8Array(buf).forEach(x => { s += String.fromCharCode(x); }); return 'data:audio/wav;base64,' + btoa(s);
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
// Voice services take a few thousand characters a request: send the answer in pieces, cut at sentence ends.
function pieces(t, max = 1500) {
  const out = []; let cur = '';
  for (const s of t.match(/[^.!?]+[.!?]*\s*/g) || [t]) { if (cur && (cur + s).length > max) { out.push(cur); cur = ''; } cur += s.slice(0, max); }
  if (cur.trim()) out.push(cur);
  return out;
}
async function remoteAudio(v, text) {
  if (v.provider === 'google') {
    const r = await fetch(GTTS + 'text:synthesize', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': v.key },
      body: JSON.stringify({ input: { text }, voice: { languageCode: v.lang || v.voice.split('-').slice(0, 2).join('-'), name: v.voice }, audioConfig: { audioEncoding: 'MP3' } }) });
    if (!r.ok) throw new Error(await errBody(r));
    const j = await r.json();
    if (!j.audioContent) throw new Error('no audio came back');
    return 'data:audio/mp3;base64,' + j.audioContent;
  }
  let r;
  if (v.provider === 'openai') r = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', headers: { Authorization: 'Bearer ' + v.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: v.model, voice: v.voice, input: text, response_format: 'mp3' }) });
  else if (v.provider === 'elevenlabs') r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(v.voice)}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': v.key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify({ text, model_id: v.model }) });
  else throw new Error('unknown voice service');
  if (!r.ok) throw new Error(await errBody(r));
  return URL.createObjectURL(await r.blob());
}
async function remoteSpeak(v, text, job) {
  for (const p of pieces(text)) {
    const src = await remoteAudio(v, p);
    const done = () => { if (src.startsWith('blob:')) URL.revokeObjectURL(src); };
    if (job !== speakJob) { done(); return; }
    player.src = src;
    await player.play();
    await new Promise(res => { player.onended = res; player.onpause = res; });
    done();
    if (job !== speakJob) return;
  }
}
async function say(text) {
  if (!text) return;
  stopSpeaking(); const job = speakJob, t = plain(text), v = activeVoice();
  if (v) {
    try { await remoteSpeak(v, t, job); return; }
    catch (e) { if (job !== speakJob) return; App.toast?.(`${VOICES[v.provider]?.short || 'The'} voice did not work (${e.message}), so the phone voice is reading it.`); }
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

// ---------- Settings: add, choose, change and remove brains and voices ----------
let form = null; // the add or change form being filled in: { type: 'brain' | 'voice', ...its fields }
const keyLink = k => (k ? `Get a key at <a href="https://${esc(k)}" target="_blank" rel="noopener">${esc(k)}</a>.` : '');
function openSettings() { form = null; renderSettings(); if (!$('#settings').open) $('#settings').showModal(); }
const brainRow = b => `<div class="sitem ${b.id === conf.brain ? 'on' : ''}"><label><input type="radio" name="brain" value="${esc(b.id)}" ${b.id === conf.brain ? 'checked' : ''}><span><b>${esc(shortName(b))}</b><small>${esc(modelLabel(b) || 'no model')}</small></span></label><button class="lnk" data-edit="${esc(b.id)}">Change</button><button class="lnk bad" data-del="${esc(b.id)}">Remove</button></div>`;
const voiceRow = v => `<div class="sitem ${v.id === conf.voice ? 'on' : ''}"><label><input type="radio" name="voice" value="${esc(v.id)}" ${v.id === conf.voice ? 'checked' : ''}><span><b>${esc(VOICES[v.provider]?.short || 'Voice')}</b><small>${esc(v.label || v.voice)}</small></span></label><button class="lnk bad" data-delv="${esc(v.id)}">Remove</button></div>`;
function renderSettings() {
  $('#sbody').innerHTML = `
    <div class="shead"><b>Settings</b><button class="ib" data-close aria-label="Close">✕</button></div>
    <h2>Look</h2>
    <div class="seg3">${[['dark', 'Dark'], ['light', 'Light'], ['auto', 'Same as phone']].map(([v, n]) => `<button data-theme="${v}" class="${App.themePref() === v ? 'on' : ''}">${n}</button>`).join('')}</div>
    <p class="note" style="margin:14px 0 0">Your keys are kept only on this phone, in this browser, and each one is sent only to its own service. Anyone using this browser can use them, so set a spend limit with each service.</p>
    <h2 style="margin-top:16px">Brain (the AI that answers)</h2>
    <div class="slist">${conf.brains.length ? conf.brains.map(brainRow).join('') : '<p class="note" style="margin:0">No brain yet. Add Claude, ChatGPT, Gemini or any other, with your own key.</p>'}</div>
    ${form?.type === 'brain' ? brainForm() : '<button class="addbtn" data-add="brain">+ Add a brain</button>'}
    <h2 style="margin-top:22px">Voice (reads answers out loud)</h2>
    <div class="slist"><div class="sitem ${conf.voice === 'phone' ? 'on' : ''}"><label><input type="radio" name="voice" value="phone" ${conf.voice === 'phone' ? 'checked' : ''}><span><b>This phone's own voice</b><small>Free</small></span></label></div>${conf.voices.map(voiceRow).join('')}</div>
    ${form?.type === 'voice' ? voiceForm() : '<button class="addbtn" data-add="voice">+ Add a voice</button>'}
    <label class="check"><input type="checkbox" data-speak ${conf.speak ? 'checked' : ''}> Read every answer out loud</label>
    <p class="note">To talk to it, use the mic button in Ask (or your keyboard's mic).</p>
    <button class="go" data-close style="width:100%;margin-top:6px">Done</button>`;
  bindSettings();
}
const opt = (v, label, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(label)}</option>`;
const keyInput = f => `<label>API key</label><div class="krow"><input type="password" data-f="key" value="${esc(f.key || '')}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste the key"><button class="ib" data-showkey aria-label="Show or hide the key">👁</button></div>`;
function brainForm() {
  const f = form, P = BRAINS[f.provider], claude = f.provider === 'claude';
  return `<div class="sbox"><b>${f.editing ? 'Change this brain' : 'Add a brain'}</b>
    <label>Service</label><select data-f="provider">${Object.entries(BRAINS).map(([k, p]) => opt(k, p.label, f.provider)).join('')}</select>
    <p class="note">${keyLink(P.keys)}${P.note ? ' ' + esc(P.note) : ''}</p>
    ${f.provider === 'other' ? `<label>Name (for you)</label><input type="text" data-f="name" value="${esc(f.name || '')}" placeholder="For example: My AI">
      <label>Address (the part before /chat/completions)</label><input type="text" data-f="base" value="${esc(f.base || '')}" placeholder="https://example.com/v1" autocapitalize="off" spellcheck="false">` : ''}
    ${keyInput(f)}
    <label>Model</label>
    ${claude ? `<select data-f="model">${MODELS.map(m => opt(m.id, `${m.name} · ${m.note}`, f.model)).join('')}</select>
      <label>How hard it thinks</label><select data-f="effort">${[['low', 'Quick'], ['medium', 'Balanced'], ['high', 'Deep (slower, costs more)']].map(([v, n]) => opt(v, n, f.effort || 'medium')).join('')}</select>
      <label class="check"><input type="checkbox" data-f="web" ${f.web !== false ? 'checked' : ''}> Search the web for late team news</label>`
    : `${f.models?.length ? `<select data-pick><option value="">Pick from the list (${f.models.length})…</option>${f.models.map(m => opt(m, m, f.model)).join('')}</select>` : ''}
      <div class="krow"><input type="text" data-f="model" value="${esc(f.model || '')}" placeholder="Type a model name, or load the list" autocapitalize="off" spellcheck="false"><button class="ib" data-load aria-label="Load the list of models" title="Load the list of models">⟳</button></div>
      ${f.provider === 'gemini' ? `<label>How hard it thinks</label><select data-f="effort">${[['low', 'Quick (fastest)'], ['medium', 'Balanced'], ['high', 'Deep (slower)']].map(([v, n]) => opt(v, n, f.effort || 'low')).join('')}</select>` : ''}
      ${P.noTools ? '<p class="note">This service cannot use the site\'s tools, so each question also sends it a summary of today\'s data.</p>' : `<label class="check"><input type="checkbox" data-f="tools" ${f.tools !== false ? 'checked' : ''}> Let it read the site's data (turn off only if the model says it cannot use tools)</label>`}`}
    <p class="note" data-msg aria-live="polite">${esc(f.msg || '')}</p>
    <div class="srow"><button class="lnk" data-test>Test</button><button class="lnk" data-cancel>Cancel</button><button class="go" data-save>${f.editing ? 'Save' : 'Add'}</button></div></div>`;
}
function voiceForm() {
  const f = form, P = VOICES[f.provider];
  return `<div class="sbox"><b>Add a voice</b>
    <label>Service</label><select data-f="provider">${Object.entries(VOICES).map(([k, p]) => opt(k, p.label, f.provider)).join('')}</select>
    <p class="note">${keyLink(P.keys)}${P.note ? ' ' + esc(P.note) : ''}</p>
    ${keyInput(f)}
    <button class="lnk" data-loadv style="margin-top:10px">Load voices</button>
    ${f.voices?.length ? `<label>Voice</label><select data-f="voice">${f.voices.map(v => opt(v.id, v.label, f.voice)).join('')}</select>` : ''}
    ${f.vmodels?.length ? `<label>Voice model</label><select data-f="model">${f.vmodels.map(m => opt(m.id, m.label, f.model)).join('')}</select>` : ''}
    <p class="note" data-msg aria-live="polite">${esc(f.msg || '')}</p>
    <div class="srow"><button class="lnk" data-sample>Play a sample</button><button class="lnk" data-cancel>Cancel</button><button class="go" data-savev>Add</button></div></div>`;
}
const msg = t => { if (form) form.msg = t; const m = $('#sbody [data-msg]'); if (m) m.textContent = t; };
function bindSettings() {
  const box = $('#sbody'), on = (sel, ev, fn) => box.querySelectorAll(sel).forEach(el => el.addEventListener(ev, e => { if (ev === 'click') e.preventDefault(); fn(el); }));
  const val = el => (el.type === 'checkbox' ? el.checked : el.value);
  on('[data-close]', 'click', () => $('#settings').close());
  on('[data-theme]', 'click', el => { App.setTheme(el.dataset.theme); renderSettings(); });
  on('input[name=brain]', 'change', el => { conf.brain = el.value; saveConf(); renderSettings(); renderChat(); });
  on('input[name=voice]', 'change', el => { conf.voice = el.value; saveConf(); renderSettings(); renderChat(); });
  on('[data-speak]', 'change', el => { conf.speak = el.checked; saveConf(); });
  on('[data-add]', 'click', el => {
    form = el.dataset.add === 'brain' ? { type: 'brain', provider: conf.brains.some(x => x.provider === 'claude') ? 'openai' : 'claude', model: MODELS[0].id, tools: true }
      : { type: 'voice', provider: 'google' };
    if (form.type === 'brain' && form.provider !== 'claude') form.model = '';
    renderSettings(); box.querySelector('.sbox')?.scrollIntoView({ block: 'nearest' });
  });
  on('[data-edit]', 'click', el => { const b = conf.brains.find(x => x.id === el.dataset.edit); form = { type: 'brain', ...b, editing: b.id, id: undefined }; renderSettings(); box.querySelector('.sbox')?.scrollIntoView({ block: 'nearest' }); });
  on('[data-del]', 'click', el => { conf.brains = conf.brains.filter(x => x.id !== el.dataset.del); if (conf.brain === el.dataset.del) conf.brain = conf.brains[0]?.id || null; saveConf(); client = null; renderSettings(); renderChat(); });
  on('[data-delv]', 'click', el => { conf.voices = conf.voices.filter(x => x.id !== el.dataset.delv); if (conf.voice === el.dataset.delv) conf.voice = 'phone'; saveConf(); renderSettings(); renderChat(); });
  on('[data-f]', 'input', el => { form[el.dataset.f] = val(el); });
  on('[data-f]', 'change', el => {
    const k = el.dataset.f; form[k] = val(el);
    if (k === 'provider') { // a different service: start its form fresh, keeping only what was typed as the key
      form = { type: form.type, editing: form.editing, provider: form.provider, key: form.key, tools: true, model: form.type === 'brain' && form.provider === 'claude' ? MODELS[0].id : '' };
      renderSettings();
    }
  });
  on('[data-pick]', 'change', el => { if (el.value) { form.model = el.value; box.querySelector('input[data-f=model]').value = el.value; } });
  on('[data-showkey]', 'click', el => { const k = el.previousElementSibling; k.type = k.type === 'password' ? 'text' : 'password'; });
  on('[data-cancel]', 'click', () => { form = null; renderSettings(); });
  on('[data-load]', 'click', loadModels);
  on('[data-test]', 'click', testBrain);
  on('[data-save]', 'click', saveBrain);
  on('[data-loadv]', 'click', loadVoiceList);
  on('[data-sample]', 'click', sampleVoice);
  on('[data-savev]', 'click', saveVoice);
}
// The service's list of models, newest first, without the ones that cannot chat.
async function loadModels() {
  const f = form;
  if (!f.key) return msg('Paste the key first.');
  if (f.provider === 'other' && !/^https:\/\//.test(f.base || '')) return msg('Type the address first (it starts with https://).');
  msg('Loading models…');
  try {
    const j = await (await compatFetch(f, '/models')).json();
    const list = (j.data || j.models || []).map(m => (typeof m === 'string' ? { id: m } : { ...m, id: m.id || m.name }))
      .filter(m => m.id && !/embed|tts|whisper|dall-e|image|audio|moderation|realtime|transcri|davinci|babbage|imagen|veo|aqa|lyria|rerank|guard|vision-preview/i.test(m.id))
      .filter(m => f.provider !== 'gemini' || (/^(models\/)?gemini-/i.test(m.id) && !/gemma|learnlm|live|native-audio|robotics|computer-use|deep-research|nano/i.test(m.id))); // only Gemini models that can call tools
    list.sort((a, b) => (b.created || 0) - (a.created || 0) || String(a.id).localeCompare(b.id));
    f.models = [...new Set(list.map(m => String(m.id).replace(/^models\//, '')))];
    if (!f.model && f.models.length) f.model = f.models[0];
    f.msg = f.models.length ? `The key works: ${f.models.length} models (newest first). Pick one, then Test.` : 'The key works, but no chat models were listed: type a model name.';
    renderSettings();
  } catch (e) { msg(errorText(e)); }
}
// A one-word test: proves the key, the address and the model all work.
async function testBrain() {
  const f = form;
  if (!f.key) return msg('Paste the key first.');
  msg('Checking…');
  if (f.provider === 'claude') {
    try {
      const c = new Anthropic({ apiKey: f.key.trim(), dangerouslyAllowBrowser: true, maxRetries: 0 });
      const ids = (await c.models.list({ limit: 100 })).data.map(m => m.id);
      msg(ids.includes(f.model) ? 'The key works and can use this model.' : `The key works, but this model is not on your account. Available: ${ids.slice(0, 6).join(', ')}.`);
    } catch (e) { msg(errorText(e)); }
    return;
  }
  if (!f.model) return msg('Pick or type a model first.');
  if (f.provider === 'other' && !/^https:\/\//.test(f.base || '')) return msg('Type the address first (it starts with https://).');
  try {
    const j = await (await compatFetch(f, '/chat/completions', { model: f.model.trim(), messages: [{ role: 'user', content: 'Reply with the single word OK.' }] })).json();
    const t = j.choices?.[0]?.message?.content;
    msg(t ? `It works. ${shortName(f)} replied: "${String(t).trim().slice(0, 40)}"` : 'It answered, but with no text. Try another model.');
  } catch (e) { msg(errorText(e)); }
}
function saveBrain() {
  const f = form;
  if (!f.key) return msg('Paste the key first.');
  if (f.provider === 'other' && !/^https:\/\//.test(f.base || '')) return msg('The address must start with https://');
  if (!f.model) return msg(f.provider === 'claude' ? 'Pick a model.' : 'Pick or type a model first (tap ⟳ to load the list).');
  const b = { id: f.editing || uid(), provider: f.provider, key: f.key.trim(), model: f.model.trim(),
    ...(f.provider === 'claude' ? { effort: f.effort || 'medium', web: f.web !== false } : { tools: f.tools !== false, ...(f.provider === 'gemini' ? { effort: f.effort || 'low' } : {}) }),
    ...(f.provider === 'other' ? { base: f.base.trim(), name: (f.name || '').trim() } : {}) };
  const i = conf.brains.findIndex(x => x.id === b.id);
  if (i >= 0) conf.brains[i] = b; else conf.brains.push(b);
  conf.brain = b.id; saveConf(); client = null; form = null;
  renderSettings(); renderChat(); App.toast?.(`${shortName(b)} is now the brain`);
}
async function loadVoiceList() {
  const f = form, key = String(f.key || '').trim();
  if (!key) return msg('Paste the key first.');
  msg('Loading voices…');
  try {
    const get = async (url, headers) => { const r = await fetch(url, { headers }); if (!r.ok) throw new Error(await errBody(r)); return r.json(); };
    if (f.provider === 'google') {
      const j = await get(GTTS + 'voices', { 'X-Goog-Api-Key': key });
      f.voices = (j.voices || []).filter(v => v.languageCodes?.some(l => l.startsWith('en-'))).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
        .map(v => ({ id: v.name, lang: v.languageCodes[0], label: `${v.name}${ACCENT[v.languageCodes[0]] ? ' · ' + ACCENT[v.languageCodes[0]] : ''}${v.ssmlGender ? ' · ' + v.ssmlGender.toLowerCase() : ''}` }));
      f.vmodels = [];
    } else if (f.provider === 'openai') {
      const j = await get('https://api.openai.com/v1/models', { Authorization: 'Bearer ' + key });
      const ids = (j.data || []).map(m => m.id).filter(id => /tts/i.test(id)).sort().reverse();
      if (!ids.length) throw new Error('this key has no voice (text-to-speech) models');
      f.vmodels = ids.map(id => ({ id, label: id }));
      f.voices = OPENAI_VOICES.map(v => ({ id: v, label: v[0].toUpperCase() + v.slice(1) }));
    } else {
      const [vs, ms] = await Promise.all([get('https://api.elevenlabs.io/v1/voices', { 'xi-api-key': key }), get('https://api.elevenlabs.io/v1/models', { 'xi-api-key': key })]);
      f.voices = (vs.voices || []).map(v => ({ id: v.voice_id, label: [v.name, v.labels?.accent, v.labels?.gender].filter(Boolean).join(' · ') }));
      f.vmodels = (Array.isArray(ms) ? ms : ms.models || []).filter(m => m.can_do_text_to_speech !== false).map(m => ({ id: m.model_id, label: m.name || m.model_id }));
    }
    if (!f.voices.length) throw new Error('no voices came back');
    f.voice = f.voices[0].id; f.model = f.vmodels[0]?.id;
    f.msg = `The key works: ${f.voices.length} voices. Pick one and play a sample.`;
    renderSettings();
  } catch (e) { msg('It said: ' + e.message); }
}
const voiceFromForm = () => { const f = form, v = f.voices?.find(x => x.id === f.voice); return { provider: f.provider, key: String(f.key).trim(), voice: f.voice, model: f.model, lang: v?.lang, label: v?.label || f.voice }; };
async function sampleVoice() {
  if (!form.key || !form.voice) return msg('Load the voices and pick one first.');
  unlockAudio(); stopSpeaking(); const job = speakJob;
  msg('Playing…');
  try { await remoteSpeak(voiceFromForm(), VOICE_SAMPLE, job); msg(''); } catch (e) { msg('It said: ' + e.message); }
}
function saveVoice() {
  if (!form.key || !form.voice) return msg('Load the voices and pick one first.');
  const v = { id: uid(), ...voiceFromForm() };
  conf.voices.push(v); conf.voice = v.id; saveConf(); form = null;
  renderSettings(); renderChat(); App.toast?.('Voice added');
}

// ---------- Wiring ----------
function init() {
  $('#gear').addEventListener('click', openSettings);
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
