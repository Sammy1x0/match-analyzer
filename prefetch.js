// Downloads and caches the per-game records the backtest and tuning need: this season for
// every league and cup, plus last season for the leagues the settings are measured on.
// Run: node prefetch.js
const lib = require('./lib');
const { LEAGUES, CUPS, TUNE } = require('./competitions');
(async () => {
  const tune = new Set(Object.values(TUNE).flat());
  const jobs = [];
  for (const l of LEAGUES) jobs.push([l, 'cur', false]);
  for (const c of CUPS) jobs.push([c, 'cur', true]);
  for (const l of LEAGUES) if (tune.has(l.key)) jobs.push([l, 'prev', false]);
  for (const [c, which, cup] of jobs) {
    try {
      const games = cup ? await lib.loadCupGames(c.key, which) : await lib.loadGames(c.key, c.sport, which);
      let failed = 0;
      await lib.pool(games, 10, async g => { if (!(await lib.summaryData(c.key, c.sport, g.id))) failed++; });
      console.log('DONE', c.key, which, games.length, 'games', failed, 'failed');
    } catch (e) { console.log('FAILED', c.key, which, e.message); }
  }
  console.log('ALL DONE');
})();
