# Match Analyzer

A website that analyzes upcoming matches in soccer (27 leagues and 8 cups), NBA, NFL, NHL,
MLB and tennis (ATP and WTA singles): win probabilities, expected score, a model pick for
every market, and a comparison with bookmaker odds. It adjusts for injuries, announced
line-ups, goalies, starting pitchers, quarterbacks and rest.

It is an analysis aid, not a source of guaranteed picks. The backtest in this repository
shows how the model has done against bookmaker lines this season; read it before trusting
any edge the site shows.

## How it works

- `model.js` - the probability models (runs in the browser and in Node).
- `competitions.js` - the leagues and cups covered.
- `lib.js` - data access and player-availability maths.
- `tennis.js` - tennis match lists, player ratings, tuning and backtest.
- `propline.js` - tennis bookmaker prices from Prop-Line, matched to the ESPN fixtures. Needs a free key in
  the `PROPLINE_API_KEY` repository secret; without it the build skips tennis prices.
- `strength.js` - league strengths for cup ties between clubs of different leagues.
- `build-data.js` - builds `public/data/*.json`. A scheduled GitHub Action runs it (asked
  four times an hour, because GitHub drops many scheduled runs) and publishes `public/` to GitHub Pages. GitHub turns scheduled runs off in a public
  repository after 60 days without a commit; re-enable it under the Actions tab if that happens.
- `public/` - the site. It makes one live request per match for odds, injuries and line-ups.
- `tune.js`, `tune-extras.js` - fit the model's settings on last season's games.
- `backtest.js` - replays this season and scores the model against what happened.
- `blend.js` - tests whether mixing the model with bookmaker prices beats either alone (so far it does
  not: the bookmaker price alone scores best in every sport).

## Run locally

    node build-data.js
    node server.js        # then open http://localhost:4173

Data comes from ESPN's public feeds, which are unofficial and can change without notice.
