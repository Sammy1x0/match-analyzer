# Match Analyzer

A website that analyzes upcoming matches in soccer (27 leagues and 8 cups), NBA, NFL, NHL,
MLB and tennis (ATP and WTA singles): win probabilities, expected score, a model pick for
every market, and a comparison with bookmaker odds. It adjusts for injuries, announced
line-ups, goalies, starting pitchers, quarterbacks and rest. It also has today's team news,
a pick history that grades every pick after the match and reviews what went wrong, and an AI
assistant (Ask) that runs on your own Claude API key.

Everything about the project in one place (features, every market, accounts, results, history):
[PROJECT.md](PROJECT.md).

It is an analysis aid, not a source of guaranteed picks. The backtest in this repository
shows how the model has done against bookmaker lines this season; read it before trusting
any edge the site shows.

## Keeping it running (read this first)

Live site: https://sammy1x0.github.io/match-analyzer/

**What updates by itself.** Fixtures, results, league tables, form, player stats and tennis
prices refresh about every 15 minutes, started by a free Cloudflare timer (set-up below). The
line "Team data updated ..." under the site's title says when. If it turns amber and says
"may be out of date", the timer has stopped: update by hand, then check the timer.

**Update by hand.** On github.com, open this repository, then Actions, then "Update data and
deploy site", then "Run workflow", then the green "Run workflow" button. It takes about a minute;
then reload the site. (If a phone browser doesn't show the button, ask it for the desktop site.)

### The Cloudflare timer

GitHub's own timer skips most of its runs, so a free Cloudflare Worker (`cloudflare-timer.js`)
asks GitHub to run the update every 15 minutes. It needs a GitHub token that can do one thing:
start updates in this repository.

**Step 1, the GitHub token** (on github.com):
1. Open this link, which fills in most of the form:
   https://github.com/settings/personal-access-tokens/new?name=match-analyzer+timer&description=Lets+the+Cloudflare+timer+start+site+updates&expires_in=none&actions=write
   (Or: profile picture, then Settings, then Developer settings, then Personal access tokens,
   then Fine-grained tokens, then Generate new token.)
2. Token name: `match-analyzer timer`. Expiration: your choice (see "Token expiry" below).
   Resource owner: Sammy1x0. Repository access: Only select repositories, then pick
   `match-analyzer`.
3. Under Permissions, Repository permissions, set **Actions** to **Read and write**. Leave
   everything else as it is.
4. Generate token, and copy it. GitHub shows it only once. Paste it nowhere except step 2.4.

**Step 2, the Worker** (on dash.cloudflare.com, free account). Cloudflare renames buttons now
and then, so the names may differ slightly:
1. Workers & Pages (https://dash.cloudflare.com/?to=/:account/workers-and-pages), then Create application, then the "Hello World" Worker template.
   Name it `match-analyzer-timer`, then Deploy.
2. On the Worker, Edit code. Delete everything there and paste all of `cloudflare-timer.js`
   (open https://raw.githubusercontent.com/Sammy1x0/match-analyzer/main/cloudflare-timer.js ,
   select all, copy). Deploy.
3. Back on the Worker: Settings, then Variables and Secrets, then Add. Type: Secret.
   Name: `GITHUB_TOKEN`. Value: the token from step 1. Deploy.
4. Settings, then Triggers, then Cron Triggers, then add one with the cron expression
   `*/15 * * * *` (or choose every 15 minutes). Save. It can take up to 15 minutes to start.
   Don't go much below 15 minutes: each update makes many requests to ESPN's unofficial feed.

**Check it.** Open the Worker's address (shown on its page, like
`https://match-analyzer-timer.<your-name>.workers.dev`). "Token works" means the token is fine;
the list under it shows the latest updates, and new ones marked "timer or started by hand"
should appear every 15 minutes. Cloudflare's own record of the timer: the Worker's Settings,
Trigger Events, View events (new Workers can take 30 minutes to show any).

**Token expiry.** When the token expires, the timer stops and the amber line appears. To fix:
make a new token (step 1), then on the Worker go to Settings, Variables and Secrets, and replace
`GITHUB_TOKEN`. Choosing "No expiration" avoids this; the token can only start updates in this
one repository, but delete it (Fine-grained tokens, then the token, then Delete) if it is ever
exposed.

### Other things to know

- **The AI assistant (Ask tab)** needs a "brain" with your own key: Settings (gear at the top),
  then "+ Add a brain". Choices: Claude, ChatGPT, Gemini, Grok, DeepSeek, Mistral, Groq, OpenRouter,
  Together, Perplexity, or any other OpenAI-compatible service (type its address). Add several and
  pick which one answers. "+ Add a voice" adds a Google Cloud, OpenAI or ElevenLabs voice for
  reading answers out (the phone's own voice is free). Keys stay on that phone, in that browser,
  and each is sent only to its own service; none is in this repository. Set a spend limit with
  each service. On another phone, add the keys there too.
- **Pick history** lives on the `pick-history` branch (one file per day in `picks/`). Every update
  locks the picks of matches starting in the next 24 hours and grades finished ones. Don't edit
  those files by hand. If the branch is ever deleted, the site still works, without history.
- **Saved matches.** Every match you open is saved on the device you opened it on (the browser's
  own storage, nothing is sent anywhere). Opening it again brings it straight back, with your own
  odds and changes; the odds, injuries and line-ups are checked again once they are more than an
  hour old (15 minutes on match day), or when you press "Check again". Clearing the browser's site
  data deletes them.
- **Tennis prices** come from Prop-Line with the key in the repository secret
  `PROPLINE_API_KEY` (Settings, then Secrets and variables, then Actions). To replace the key,
  edit that secret. The free plan allows 1,000 requests a day; each update uses one. If tennis
  prices vanish, open the latest run under Actions, then "build", and read the "Tennis prices"
  line.
- **Backup timer.** `.github/workflows/backup-timer.yml` asks GitHub's own timer for an update
  once an hour. GitHub skips many of those and switches it off after 60 days without activity in
  the repository. That is harmless: the update itself has no schedule, so it is never switched
  off. To switch the backup back on: Actions, then Backup timer, then Enable workflow.
- **What does not update by itself:** the backtest's "picks right X% this season" track records
  (`backtest-results.json`, `tennis-results.json`; the live pick history does update itself) and the model's tuned settings. They change
  only when `node backtest.js`, `node tune-extras.js` or `node tennis.js` are run again on a
  computer with Node.js and the results are committed. The site works without that; those
  figures just get older. New seasons are picked up automatically.
- **If a league stops showing new matches:** ESPN's feeds are unofficial and can change. Each
  league updates on its own, so one failing doesn't stop the others; the run's log (Actions,
  latest run, "build") says which one failed, and the site keeps that league's last good data.

## How it works

- `model.js` - the probability models (runs in the browser and in Node).
- `competitions.js` - the leagues and cups covered.
- `lib.js` - data access and player-availability maths.
- `tennis.js` - tennis match lists, player ratings, tuning and backtest.
- `propline.js` - tennis bookmaker prices from Prop-Line, matched to the ESPN fixtures. Needs a free key in
  the `PROPLINE_API_KEY` repository secret; without it the build skips tennis prices.
- `strength.js` - league strengths for cup ties between clubs of different leagues.
- `build-data.js` - builds `public/data/*.json`. The GitHub Action `.github/workflows/pages.yml` runs it
  and publishes `public/` to GitHub Pages; `cloudflare-timer.js` and `backup-timer.yml` start it (see above).
- `public/` - the site. It makes one live request per match for odds, injuries and line-ups, and saves
  each opened match on the device.
- `tune.js`, `tune-extras.js` - fit the model's settings on last season's games.
- `backtest.js` - replays this season and scores the model against what happened.
- `blend.js` - tests whether mixing the model with bookmaker prices beats either alone (so far it does
  not: the bookmaker price alone scores best in every sport).

## Run locally

    node build-data.js
    node server.js        # then open http://localhost:4173

Data comes from ESPN's public feeds, which are unofficial and can change without notice.
