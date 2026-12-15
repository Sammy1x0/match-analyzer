// Downloads and caches the per-game records the backtest and tuning need (two seasons).
const lib = require('./lib');
const LEAGUES = [['eng.1', 'soccer'], ['esp.1', 'soccer'], ['ita.1', 'soccer'], ['ger.1', 'soccer'], ['fra.1', 'soccer'], ['nba', 'basketball'], ['nfl', 'football'], ['nhl', 'hockey']];
(async () => {
  for (const which of ['cur', 'prev']) for (const [key, sport] of LEAGUES) {
    const games = await lib.loadGames(key, sport, which);
    let done = 0, failed = 0;
    await lib.pool(games, 8, async g => { if (!(await lib.summaryData(key, sport, g.id))) failed++; if (++done % 200 === 0) console.log(key, which, done + '/' + games.length); });
    console.log('DONE', key, which, games.length, 'games', failed, 'failed');
  }
  console.log('ALL DONE');
})();
