# Match Analyzer: everything about the project

Written 16 December 2026, when the project was handed over. This file is public (the repository
is public), so it names every account and key the site uses but never holds a password, a key,
a token or an email address. Keep those in your own notes.

For day-to-day upkeep (updating by hand, replacing the token or the tennis key) see
"Keeping it running" in [README.md](README.md).

---

## 1. The short version

- A website that analyses upcoming matches in soccer, basketball (NBA), American football (NFL),
  hockey (NHL), baseball (MLB) and tennis (men's ATP and women's WTA singles).
- For each match it gives each side's chance of winning, the expected score, a model pick in
  every market, and how the model's chances compare with the bookmaker's.
- It allows for injuries, announced line-ups, starting goalies and pitchers, quarterbacks and
  rest days.
- It runs on free services and refreshes itself every 15 minutes, with nobody needing to touch
  a computer.
- It keeps an honest **pick history**: every pick is locked before kick-off and graded after,
  with a review of what went wrong. There is a **Team news** page, and an **AI assistant** (Ask)
  that runs on your own Claude API key.
- **How good it is:** tested on this season's games, the bookmaker's favourite won more often
  than the model's pick (54.8% vs 52.6% of 6,740 games). Betting every price the model liked
  lost 9.4% of the money staked. Use it as an analysis aid, not as a source of sure picks.

## 2. Links and where things live

| What | Where |
|---|---|
| The site (also on the phone's home screen) | https://sammy1x0.github.io/match-analyzer/ |
| The code, this file, the README | https://github.com/Sammy1x0/match-analyzer |
| Update history (every refresh, with logs) | the repository's **Actions** tab |
| Hosting | GitHub Pages, published by the "Update data and deploy site" workflow |
| The 15-minute timer | a Cloudflare Worker named `match-analyzer-timer` (address: `https://match-analyzer-timer.<your Cloudflare subdomain>.workers.dev`) |

## 3. Accounts, keys and settings

Nothing secret is written here: only the names, so you know what exists and where.

| Service | Account / name | What it is for | Where its settings live |
|---|---|---|---|
| GitHub | user **Sammy1x0** | Holds the code (public repository `match-analyzer`), runs the updates (GitHub Actions) and hosts the site (GitHub Pages) | github.com, signed in as Sammy1x0 |
| GitHub secret | `PROPLINE_API_KEY` | The Prop-Line key, used by each update to download tennis prices | Repository → Settings → Secrets and variables → Actions |
| GitHub fine-grained token | named `match-analyzer timer` | Lets the Cloudflare timer start updates. Made from the README's link: `match-analyzer` repository only, the single permission **Actions: Read and write**, no expiry date (check its page to confirm) | github.com → Settings → Developer settings → Personal access tokens → Fine-grained tokens |
| Cloudflare | a free account | Runs the timer (`cloudflare-timer.js`) every 15 minutes | dash.cloudflare.com → Workers & Pages → `match-analyzer-timer` |
| Cloudflare secret | `GITHUB_TOKEN` | Holds the GitHub token above. Cloudflare hides it once saved | Worker → Settings → Variables and Secrets |
| Cloudflare cron trigger | every 15 minutes (`*/15 * * * *`) | When the timer fires | Worker → Settings → Trigger Events |
| Prop-Line | a free account (1,000 requests a day) | Tennis match-winner prices from many bookmakers. The key arrived by email at sign-up | prop-line.com |
| ESPN | no account | Fixtures, results, stats, injuries, line-ups and US and soccer odds. Unofficial public feeds | – |
| GitHub branch | `pick-history` | The pick history, written by every update (one file per day in `picks/`) | github.com/Sammy1x0/match-analyzer/tree/pick-history |
| AI brains (optional, your own accounts) | Claude (Anthropic), ChatGPT (OpenAI), Gemini (Google), Grok (xAI), DeepSeek, Mistral, Groq, OpenRouter, Together, Perplexity, or any OpenAI-compatible service | The assistant's brain. Each key is added in the site's Settings (+ Add a brain) on each phone; stored only in that phone's browser and sent only to that service | Each service's own site: platform.claude.com, platform.openai.com, aistudio.google.com, console.x.ai, platform.deepseek.com, console.mistral.ai, console.groq.com, openrouter.ai, together.ai, perplexity.ai |
| AI voices (optional, your own accounts) | Google Cloud Text-to-Speech, OpenAI voices, ElevenLabs | Natural voices for reading answers (+ Add a voice). Same storage rule as the brains | console.cloud.google.com, platform.openai.com, elevenlabs.io |

Which email address each account was opened with is deliberately not written here; it's in your
own email inbox (look for the sign-up emails from GitHub, Cloudflare and Prop-Line).

Everything except the AI assistant is on free plans. There is nothing to pay and nothing to renew,
apart from the GitHub token if you ever give it an expiry date. The assistant's brains and voices
are billed by their own services per use (Claude answers show their rough cost; Gemini, Groq and
ElevenLabs have free tiers), so set a spend limit with each.

## 4. What the site does

### Layout

Four tabs at the bottom: **Matches**, **Team news**, **Ask** and **History**. At the top: a dot
showing whether the data is fresh (the update time is under the Matches title), a **light/dark**
switch (sun or moon), a **refresh** button (newest data, and the open match's odds, injuries and
line-ups checked again) and **Settings** (Look: dark, light or same as the phone; the AI brains;
the voices).

### Home screen (Matches)

- **Fixtures first.** The coming days' matches in every covered competition, grouped by
  competition, with **sport chips** (Soccer, NBA, NFL, NHL, MLB, Tennis), a **competition
  filter** and **day buttons** (Today, Tomorrow, then the next days). Each match shows both
  badges and, for matches in the next 24 hours, the model's chances, the draw, how many key
  players are out and whether line-ups are in.
- **Your matches.** A row listing the matches you have opened before. Each one is saved on that
  device (see "Saved matches" below).
- **Any two teams.** A picker to analyse any two teams or players from the same competition as a
  hypothetical match.
- **The update time** at the top (a green dot and a time) shows when the data was last refreshed.
  If it is more than 3 hours old it turns amber and says "Data N h old", which means the timer
  has stopped.
- **Installable.** It has an icon and a home-screen manifest, so it opens like an app from the
  phone's home screen.

### A match

A match opens full screen. **Swipe left or right** (or use the arrows at the top) for the next or
previous match in the same competition; **Back** returns to the list where you were.

From top to bottom:

1. **Header.** Both sides, their records, the expected score (expected sets in tennis), and the
   date, competition and round of the match.
2. **Model bar.** The model's chances of home win, draw (where draws are possible) and away win.
3. **Bookmaker bar.** The bookmaker's chances from their prices with the margin taken out, shown
   once every result has a price. Prices come in automatically for soccer and the US sports
   (from ESPN) and for tennis match winners (from Prop-Line), or can be typed in.
4. **The lean.** A one-line summary of what the model thinks.
5. **Model's most confident picks.** Up to 12 picks above 55%, across every market, each with how
   often picks in that market were right this season.
6. **What the numbers say.** Plain-language reasons: form, attack and defence, home and away
   records, injuries, rest and so on.
7. **Team news.** Each side's injury report with each player's share of the team's usual
   output, whether the line-up is announced, and the latest headlines (tap to read). An
   **Ask AI about this match** button sends the match to the assistant.
7. **Availability** (not tennis). Each side's key players marked In, ? or Out, pre-set from the
   injury report or the announced line-up. You can change them and the numbers update. Also the
   starting goalie (NHL) or starting pitcher (MLB), prefilled from the announced starters.
8. **All markets: model vs bookmaker.** Every market with the model's chance, the fair odds, a
   box for the bookmaker's odds (decimal like 2.10 or American like +110), the bookmaker's chance
   and the **edge** (how much the model expects back per unit staked at that price). Lines can
   be changed, for example a total of 2.5 changed to 3.5. A box lists **where the model is higher
   than the odds**.
9. **Player props.** Each player's projection, with over and under chances for any line.
10. **Track record.** How the model did in this competition when this season was replayed.
11. **Head to head on the numbers.** A side-by-side table of ratings, scoring, form, home and
    away splits, stat averages, strength of schedule, rest days and streak.
12. **Recent games.** Each side's last results.
13. **What the model uses and what it doesn't.** An honest note at the bottom.

**Tennis matches** also have a best-of-3 or best-of-5 switch. Men's main-draw matches at the
four majors are set to best of 5.

### Team news

Every match in the next 24 hours, checked every 15 minutes: first the **biggest absences** across
all of them (player, team, status, share of the team's output), then each match with the model's
and the bookmaker's favourite, both sides' injuries, line-ups and headlines. Soccer feeds carry no
injury report, only line-ups about an hour before kick-off.

### Pick history

- Every update **locks** the site's picks for each match starting in the next 24 hours, exactly
  as the site shows them then (the same code as the page): the result pick, the confident picks,
  value picks (the model's chance beats the bookmaker's price by 5% or more), the bookmaker's
  prices and who the model expected to play. It is locked again on each update until kick-off,
  then never changed.
- After the match it is **graded** with the backtest's rules, and **reviewed**: the score
  against the expected score, upsets, whether the bookmaker saw it coming, players expected to
  play who did not (or the other way round), a different goalie or starting pitcher, and
  team-stat picks that missed by a lot.
- The History tab shows the totals (result picks right, the bookmaker's favourite on the same
  games, confident picks against what the model said, value-pick profit or loss), **where it
  goes wrong** across all matches, a table by sport, and every match with its picks and review.
- It started on 16 December 2026, so its numbers are small at first. Postponed matches are
  marked "not played" and left out.

### Ask (the AI assistant)

- A chat with Claude that answers from the site's own data through tools: the fixture list,
  the full analysis of any match with live prices, injuries and line-ups, today's team news, the
  pick history and the backtest. It can also search the web for late news (Settings).
- **Talk to it:** the mic button (where the phone's browser supports it; otherwise the keyboard's
  mic). **Hear it:** "Read aloud" under each answer, or "Read every answer out loud" in Settings.
  The voice is the phone's own (free), or one added in Settings (+ Add a voice): Google Cloud,
  OpenAI or ElevenLabs, with Load voices and Play a sample. If an added voice fails, the phone's
  voice reads instead.
- Before a key is added, the Ask tab still shows the assistant's screen; anything sent gets a
  note to add the key.
- Runs on **a brain you add** in Settings with your own key: Claude (Opus 5.5, Sonnet 5.5 or
  Haiku 5.5, with web search and a rough cost under each answer), ChatGPT, Gemini, Grok, DeepSeek,
  Mistral, Groq, OpenRouter, Together, Perplexity, or any OpenAI-compatible service (its address,
  key and model). For each: Load the list of models, Test, Add. Several can be added; the one
  ticked answers, and each answer says which brain wrote it. Switching brains mid-chat carries
  the conversation over as text. A brain that cannot use tools (Perplexity, or any with "read the
  site's data" turned off) gets a summary of today's data with each question instead.
- It is told to be straight: picks are leans, the bookmaker is usually closer, and it must not
  suggest stake sizes. The chat is kept on the phone until **New chat**.

### Saved matches

- Every match you open is saved **on that device**, in the browser's own storage. Nothing is
  sent anywhere.
- Opening the match again is instant. The odds, injuries and line-ups the site checked come
  back without loading again. They are checked again once they are more than an hour old (15
  minutes on match day), or when you press **Check again**.
- Your own changes come back too: odds you typed, lines you changed, players marked in or out,
  the chosen starter, and best of. **Clear my changes** resets them.
- Saved matches are forgotten a day after they are played, and at most 60 are kept. Clearing
  the browser's data for the site deletes them. Each device keeps its own.

## 5. What it covers

**Soccer leagues (27):** Premier League, Championship, League One and League Two (England); La
Liga and La Liga 2 (Spain); Serie A and Serie B (Italy); Bundesliga and 2. Bundesliga (Germany);
Ligue 1 and Ligue 2 (France); Eredivisie (Netherlands); Primeira Liga (Portugal); Premiership
(Scotland); Pro League (Belgium); Super Lig (Turkey); Super League (Greece); Bundesliga (Austria);
Superliga (Denmark); Eliteserien (Norway); Allsvenskan (Sweden); Serie A (Brazil); Liga
Profesional (Argentina); Liga MX (Mexico); MLS (USA); Pro League (Saudi Arabia).

**Soccer cups (8):** UEFA Champions League, Europa League and Conference League; EFL Cup and FA
Cup (England); Coppa Italia; Copa del Rey (Spain); DFB-Pokal (Germany). Cup teams are rated from
their league games, adjusted for how strong their league is (`strength.json`), so clubs from
different leagues and divisions can be compared.

**US sports:** NBA, NFL, NHL, MLB.

**Tennis:** ATP and WTA singles at the tournaments ESPN lists, mainly tour-level events and the
majors. Challenger and ITF matches are not in ESPN's list, so they don't appear, even though Prop-Line
prices them.

A competition only shows fixtures while it is in season. When a new season starts, the site
switches over by itself.

## 6. Every market, by sport

### Soccer: 45 markets, 114 outcomes, plus player props

- **Main:** Match result, Double chance, Draw no bet, Total goals, Both teams to score.
- **More options:** Handicap, Win to nil, Total goals odd/even, each team's goals.
- **Halves:** 1st half result, 1st half goals.
- **Correct score.**
- **Corners:** total, most, each team's.
- **Bookings:** total, most, each team's.
- **Shots:** total, most and each team's shots; the same for shots on target.
- **Fouls, offsides, tackles, saves:** total, most and each team's, for fouls, offsides, tackles
  and goalkeeper saves.
- **Player props:** goals (to score), assists, shots, shots on target, fouls committed, cards (to
  be booked), and goalkeeper saves.

### NBA: 38 markets, 97 outcomes, plus player props

- **Main:** Moneyline, Point spread, Total points.
- **More options:** Alternative spreads, Alternative totals, each team's points, Winning margin.
- **Halves and quarters:** 1st half winner, spread and total; 1st quarter winner, spread and
  total.
- **Team stats:** total, most and each team's rebounds, assists, 3-pointers made, turnovers,
  steals and blocks.
- **Player props:** points, rebounds, assists, 3-pointers made, steals, blocks, turnovers, and
  points + rebounds + assists.

### NFL: 34 markets, 86 outcomes, plus player props

- **Main:** Moneyline, Point spread, Total points.
- **More options:** Alternative spreads, Alternative totals, each team's points, Winning margin.
- **Halves and quarters:** 1st half winner, spread and total; 1st quarter winner, spread and
  total.
- **Team stats:** total, most and each team's total yards, passing yards, rushing yards, first
  downs and turnovers.
- **Player props:** passing yards, passing touchdowns, completions, rushing yards, receptions,
  receiving yards, and touchdowns (rushing + receiving).

### NHL: 25 markets, 58 outcomes, plus player props

- **Main:** Moneyline (including overtime), Regulation-time result, Total goals.
- **More options:** Puck line, Total goals odd/even, each team's goals.
- **Periods:** 1st period result, 1st period goals.
- **Team stats:** total, most and each team's shots on goal, hits, blocked shots and penalty
  minutes.
- **Player props:** goals (to score), assists, points, shots on goal, and goalie saves.

### MLB: 24 markets, 56 outcomes, plus player props

- **Main:** Moneyline (including extra innings), Result after 9 innings, Run line, Total runs.
- **More options:** each team's runs.
- **Innings:** 1st 5 innings result, 1st 5 innings runs.
- **Team stats:** total, most and each team's hits, home runs, batter strikeouts and walks.
- **Player props:** pitcher strikeouts, pitcher hits allowed, pitcher earned runs, batter hits,
  runs batted in, runs scored, and home runs.

### Tennis: 9 markets, 27 outcomes

- **Main:** Match winner, Set score.
- **Sets:** Total sets, 1st set winner, 1st set total games, 1st set score.
- **Games:** Total games, Games handicap, Tie-break in the match.

In every market the model marks its pick (the outcome it rates most likely). Every over/under
line can be changed.

## 7. How the model works

**Soccer, hockey and baseball.** These are count models: goals or runs.
- Each team gets an attack rating and a defence rating from this season's results, with recent
  games weighted extra and early-season numbers pulled toward the league average.
- These combine with home advantage into expected goals for each side, and from those into the
  chance of every score.
- Soccer adds a correction for low scores (draws like 0-0 and 1-1 happen a little more often than
  a plain count model says).
- Baseball allows for run totals spreading wider than a plain count model, and for extra innings.
- Every market is read off the score chances. Corners, cards, shots and the other team stats use
  each team's own averages, with home and away effects and their own spread.

**Basketball and American football.**
- Each team gets a net rating (points for minus against, adjusted the same way).
- That plus home advantage gives an expected margin and an expected total, and the markets come
  from bell curves around them (spreads, totals, halves, quarters, winning margins).

**Who is available.**
- Each player's share of their team's usual output is worked out from recent games' player
  records.
- Missing players reduce the team's expected output, and the amount was tuned on last season.
- The NHL starting goalie and the MLB starting pitcher are rated separately: save rate for a
  goalie, runs allowed per 9 innings for a pitcher.
- In the NBA, back-to-back games count against a team.
- Testing found that missing skaters (NHL) and batters (MLB) made no measurable difference, so in
  those sports only the goalie or pitcher changes the numbers.

**Player props.** A player's average over recent games, scaled to how many goals or points their
team is expected to score, with a spread tuned per stat.

**Tennis.**
- Each player gets a rating (Elo) from two years of singles results. A newer player's rating
  moves faster, because there is less to go on.
- The ratings feed a point-by-point model of serve and return, which gives the chance of each
  set score, total games, tie-breaks and so on, for best of 3 or best of 5.
- It also allows for players having good and bad days.
- The settings were tuned on past matches (`tennis-params.json`).

**The bookmaker's chance.** When every outcome of a market has a price, the prices are converted to
chances with the bookmaker's margin removed. With only some prices, the chance is shown in grey
because it still includes the margin.

**Tuning.**
- The settings (`params.json`) were fitted on last season's games and then tested on this
  season's (`tune.js`, `tune-extras.js`).
- That covers home advantage, how much recent form counts, injury effects, spreads and the
  team-stat factors.
- Testing on games the model was not fitted on keeps the results honest.

## 8. Where the data comes from

| Data | Source | When |
|---|---|---|
| Fixtures, results, tables, schedules | ESPN's public feeds (standings, team schedules, scoreboards) | Every update (every 15 minutes) |
| Team and player stats, player shares | ESPN game summaries (box scores, rosters), saved between updates so only new games are downloaded | Every update |
| Tennis results, players, fixtures | ESPN tennis scoreboards (two years of results) | Every update |
| Tennis match-winner prices | Prop-Line: the middle price of all bookmakers listing the match, matched to ESPN's fixtures by player names and start time | Every update |
| Odds, injuries, line-ups, probable starters (soccer and US sports) | ESPN's summary for that match, fetched by your phone when you open it | Each time you open a match (or from the saved copy) |
| Team news and the pick-history locks | The same ESPN summaries, read by each update for every match in the next 24 hours | Every update |
| Late news in the assistant's answers | Claude's web search, when it is on in Settings | When you ask |

ESPN's feeds are unofficial: free and open, but undocumented, so they could change. Each
competition updates on its own, so if one fails the others carry on and the site keeps that
competition's last good data.

## 9. How it keeps itself updated

1. **Every 15 minutes** the Cloudflare Worker (`cloudflare-timer.js`) asks GitHub to run the
   "Update data and deploy site" workflow (`.github/workflows/pages.yml`).
2. The workflow runs `build-data.js`, which:
   - downloads the latest data;
   - rebuilds every competition file in `public/data/`;
   - adds the tennis prices (`propline.js`);
   - then `history.js` locks, grades and reviews picks, writes today's team news, and saves the
     history to the `pick-history` branch (if that step fails, the site is still published);
   - marks the page's scripts with a version code, so phones load new versions straight away;
   - publishes the site to GitHub Pages.
   
   A run takes about a minute.
3. **The backup timer** (`.github/workflows/backup-timer.yml`) asks GitHub's own scheduler for an
   update once an hour. GitHub skips most of those runs, so it is only a backup.
4. **Any code change** pushed to the repository also triggers an update.
5. **By hand:** Actions → Update data and deploy site → Run workflow.

Things that work in your favour:
- GitHub switches off scheduled workflows in public repositories after 60 days without
  activity. Only the backup timer has a schedule, so the main update can never be switched off.
- The Cloudflare timer works whether or not any computer is on.
- If updates ever stop, the amber "Data N h old" label at the top shows it.

## 10. How good it is (honest results)

Every number below comes from replaying this season: the model only saw games played before each
match it predicted.

### Results by competition

"Games" counts the games replayed that had bookmaker prices. "Model right" means the model's most
likely result happened. "Bookmaker right" means the bookmaker's favourite won. "Bets" counts
every result, total and spread where the model expected at least 5% profit at the bookmaker's
price, staked 1 unit each. "Return" is profit per unit staked.

| Competition | Games | Model right | Bookmaker right | Bets | Return |
|---|---|---|---|---|---|
| Premier League (England) | 90 | 45.6% | 47.8% | 155 | +9.9% |
| Championship (England) | 177 | 51.4% | 50.8% | 221 | -12.0% |
| League One (England) | 143 | 48.3% | 47.6% | 211 | -4.5% |
| League Two (England) | 151 | 47.7% | 46.4% | 217 | +10.5% |
| La Liga (Spain) | 101 | 49.5% | 52.5% | 167 | -24.9% |
| La Liga 2 (Spain) | 119 | 47.1% | 52.9% | 146 | +6.9% |
| Serie A (Italy) | 90 | 56.7% | 61.1% | 125 | +1.2% |
| Serie B (Italy) | 110 | 38.2% | 41.8% | 121 | -21.0% |
| Bundesliga (Germany) | 58 | 50.0% | 44.8% | 82 | -1.3% |
| 2. Bundesliga (Germany) | 80 | 51.3% | 51.3% | 97 | -25.5% |
| Ligue 1 (France) | 72 | 54.2% | 52.8% | 110 | -8.5% |
| Ligue 2 (France) | 74 | 47.3% | 50.0% | 73 | -12.9% |
| Eredivisie (Netherlands) | 88 | 48.9% | 46.6% | 134 | +14.3% |
| Primeira Liga (Portugal) | 69 | 52.2% | 56.5% | 121 | -6.1% |
| Premiership (Scotland) | 69 | 47.8% | 49.3% | 122 | -24.9% |
| Pro League (Belgium) | 72 | 48.6% | 59.7% | 109 | -24.8% |
| Super Lig (Turkey) | 63 | 66.7% | 66.7% | 111 | -28.0% |
| Super League (Greece) | 54 | 68.5% | 66.7% | 90 | -46.1% |
| Bundesliga (Austria) | 60 | 61.7% | 63.3% | 77 | +8.0% |
| Superliga (Denmark) | 55 | 47.3% | 52.7% | 93 | -9.2% |
| Eliteserien (Norway) | 191 | 51.3% | 56.5% | 277 | -15.5% |
| Allsvenskan (Sweden) | 192 | 47.9% | 53.1% | 251 | -5.1% |
| Serie A (Brazil) | 291 | 49.5% | 55.0% | 406 | -17.4% |
| Liga Profesional (Argentina) | 416 | 42.5% | 42.5% | 530 | -11.3% |
| Liga MX (Mexico) | 113 | 38.1% | 45.1% | 155 | -17.4% |
| MLS (USA) | 446 | 47.3% | 49.1% | 492 | -13.6% |
| Pro League (Saudi Arabia) | 79 | 58.2% | 55.7% | 137 | -16.5% |
| UEFA Champions League | 69 | 52.2% | 58.0% | 119 | -9.5% |
| UEFA Europa League | 38 | 52.6% | 60.5% | 63 | -28.4% |
| UEFA Conference League | 21 | 61.9% | 57.1% | 30 | +16.9% |
| EFL Cup (England) | 10 | 30.0% | 30.0% | 12 | +35.4% |
| FA Cup (England) | 25 | 44.0% | 40.0% | 37 | +4.3% |
| Coppa Italia | 3 | 66.7% | 66.7% | 3 | -100.0% |
| Copa del Rey (Spain) | 5 | 0.0% | 20.0% | 9 | +13.9% |
| DFB-Pokal (Germany) | 20 | 55.0% | 55.0% | 38 | -22.7% |
| NBA | 285 | 63.5% | 65.3% | 528 | -8.9% |
| NFL | 148 | 66.2% | 67.6% | 299 | -12.1% |
| NHL | 396 | 56.8% | 62.1% | 378 | -14.2% |
| MLB | 2,197 | 56.0% | 57.7% | 1,970 | -4.8% |
| **All of the above** | **6,740** | **52.6%** | **54.8%** | **8,316** | **-9.4%** |

The small competitions, the cups especially, have too few games to mean much. The few positive
returns are within what chance alone produces at these sample sizes.

### Tennis (2026 season, replayed)

| | Matches | Winner picked right | Set score: said / happened | Total games: said / happened |
|---|---|---|---|---|
| ATP | 3,331 | 63.3% | 41.7% / 40.4% | 58.8% / 57.5% |
| WTA | 5,410 | 62.9% | 43.0% / 42.7% | 59.2% / 59.3% |

"Said / happened" checks calibration: when the model's pick in a market averaged 41.7%, it
happened 40.4% of the time. All nine tennis markets were within about 2 points. There is no
profit-and-loss record for tennis because no past bookmaker prices were available to replay.

### Mixing the model with the bookmaker

`blend.js` tested whether a mix of the model's chance and the bookmaker's beats either alone, on
games it was not fitted on. **It doesn't:**
- The bookmaker's price alone was the most accurate in every sport and market.
- Betting on the model's edges alone lost 10.0% (7,261 bets, give or take 2.8%).
- The best mix lost 8.8% on far fewer bets (273, give or take 14.5%).

That is why the site shows the bookmaker's chance next to the model's, and warns that when the two
differ a lot, the bookmaker is usually right.

### What this means

- The model is a good way to understand a match: who is stronger, by how much, what each
  market is likely to do, and what changes if a key player is out.
- It does not beat bookmakers. Their prices include team news, the referee, motivation, weather
  and money from sharp bettors. The model has none of those.
- Treat an "edge" as a reason to look closer, not as a bet. Never stake money you can't afford to
  lose.

## 11. What it doesn't know (limits)

- **Soccer:** the referee (a big factor for cards), throw-ins and goal kicks (not in the feed),
  and late team news before line-ups are announced.
- **All sports:** motivation, tactics, weather, and travel apart from rest days.
- **Tennis:** the court surface (the feed doesn't give it, so a clay specialist is rated the same
  on grass), and fitness and injuries. Only match-winner prices come in automatically.
- **Baseball props** are a little under-confident. The count model can't represent stats that
  vary less than a plain count would.
- **Player props** don't shift a missing team-mate's share to the others.
- The **"picks right X% this season"** figures and the tuned settings don't refresh by
  themselves. They change only when the backtest and tuning scripts are rerun on a computer with
  Node.js (`node backtest.js`, `node tune-extras.js`, `node tennis.js`) and the results are
  pushed.
- **ESPN** could change or close its unofficial feeds. **Prop-Line** could change its free plan.

## 12. Every file in the repository

| File | What it is |
|---|---|
| `README.md` | Summary, the "Keeping it running" guide, and how to run it on a computer |
| `PROJECT.md` | This file |
| `public/index.html` | The page: layout and styles |
| `public/app.js` | Everything you see and tap: tabs, fixtures, match page and swipe, markets, odds, saved matches, team news, history, refresh |
| `public/ai.js` | The AI assistant: brains (Claude through Anthropic's SDK; the others through the OpenAI-style chat format), the tools that read the site's data, voices, Settings |
| `public/model.js` | Copy of `model.js` for the browser (made by each update) |
| `public/manifest.json`, `public/icon-*.png` | Home-screen app name and icons |
| `public/data/*.json` | The data the site reads: one file per competition, plus `fixtures.json` and `index.json`. Rebuilt by every update |
| `model.js` | The models and every market |
| `competitions.js` | The list of leagues and cups, and which leagues each cup's teams come from |
| `lib.js` | Downloading from ESPN, extracting game and player records, availability maths |
| `build-data.js` | The update: builds `public/data`, adds tennis prices, stamps script versions |
| `history.js` | The pick history (lock, grade, review) and today's team news (`news.json`, `history.json`) |
| `pick-history` branch | The stored history: `picks/YYYY-MM-DD.json`, one file per day |
| `tennis.js` | Tennis results, ratings, fixtures, tuning and backtest |
| `propline.js` | Tennis prices from Prop-Line, matched to fixtures |
| `strength.js`, `strength.json` | League strengths for cup ties between leagues |
| `tune.js`, `tune-extras.js` | Fit the model's settings on last season |
| `params.json`, `tennis-params.json` | The fitted settings |
| `backtest.js`, `backtest-results.json` | Replay this season and score the model; the results the site's track records use |
| `tennis-results.json` | Tennis backtest results |
| `blend.js` | The model-plus-bookmaker mixing test |
| `prefetch.js` | Downloads past games' records in bulk (used before tuning) |
| `server.js` | Small local web server to run the site on a computer (`node server.js`) |
| `cloudflare-timer.js` | The Cloudflare Worker that starts an update every 15 minutes |
| `.github/workflows/pages.yml` | The update and publish workflow |
| `.github/workflows/backup-timer.yml` | GitHub's own hourly backup timer |
| `.gitignore` | Files kept off GitHub (caches and logs) |

## 13. How it was built (history)

**15 December 2026**
- First version: soccer, NBA, NFL and NHL, with the models, a backtest and the data pipeline.
  Then the models were tuned on last season.
- App icon and home-screen install.
- Injuries, line-ups and goalies added to the model, then markets for every sport: corners,
  bookings, shots, correct score, halves and periods, and team and player stats.
- Published to GitHub Pages for phone use.
- 17 more leagues and 8 cups, team and player markets for every sport, and the fixtures-first
  home screen.
- MLB baseball and ATP/WTA tennis.

**16 December 2026**
- Full honest check. Then: refresh hourly, handle the switch between seasons, and clearer tennis
  messages.
- The model-plus-bookmaker mixing test (`blend.js`).
- The bookmaker's chance shown next to the model's, for all sports including tennis.
- Script version stamping, so phones get new versions straight away.
- Tennis prices from Prop-Line, and the "may be out of date" warning.
- GitHub's own timer turned out to skip most runs, so the update moved to the Cloudflare timer
  (every 15 minutes), with GitHub's timer kept as a backup.
- The "Keeping it running" guide in the README.
- Saved matches: reopening a match is instant, and your changes are kept.
- This document.

**17 December 2026**
- Pick history: picks locked before kick-off, graded after, with a review of what went wrong. The
  first night graded 15 matches.
- The page's match set-up moved into `model.js`, shared with the history, so the history records
  exactly what the site showed. The confident picks now hold at most 4 player lines.
- New design: tabs, fixture cards with badges and chances, swipe between matches, Team news page.
- The AI assistant (Ask) with your own Claude API key, voice, Settings and a refresh button.
- The Ask screen shows before any key is added; everything fits phones down to the narrowest.
- More brains (ChatGPT, Gemini, Grok, DeepSeek, Mistral, Groq, OpenRouter, Together, Perplexity, or
  any OpenAI-compatible service) and voices (Google Cloud, OpenAI, ElevenLabs), added with "+ Add".

Every change, with its explanation, is in the repository's commit history (the **Commits** link
on the repository page).
