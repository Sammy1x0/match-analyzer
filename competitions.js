// Every competition the site covers. Cups have no table of their own: their teams are
// rated from their domestic league, so each cup lists the leagues its teams come from.
const LEAGUES = [
  { key: 'eng.1', sport: 'soccer', name: 'Premier League (England)' },
  { key: 'eng.2', sport: 'soccer', name: 'Championship (England)' },
  { key: 'eng.3', sport: 'soccer', name: 'League One (England)' },
  { key: 'eng.4', sport: 'soccer', name: 'League Two (England)' },
  { key: 'esp.1', sport: 'soccer', name: 'La Liga (Spain)' },
  { key: 'esp.2', sport: 'soccer', name: 'La Liga 2 (Spain)' },
  { key: 'ita.1', sport: 'soccer', name: 'Serie A (Italy)' },
  { key: 'ita.2', sport: 'soccer', name: 'Serie B (Italy)' },
  { key: 'ger.1', sport: 'soccer', name: 'Bundesliga (Germany)' },
  { key: 'ger.2', sport: 'soccer', name: '2. Bundesliga (Germany)' },
  { key: 'fra.1', sport: 'soccer', name: 'Ligue 1 (France)' },
  { key: 'fra.2', sport: 'soccer', name: 'Ligue 2 (France)' },
  { key: 'ned.1', sport: 'soccer', name: 'Eredivisie (Netherlands)' },
  { key: 'por.1', sport: 'soccer', name: 'Primeira Liga (Portugal)' },
  { key: 'sco.1', sport: 'soccer', name: 'Premiership (Scotland)' },
  { key: 'bel.1', sport: 'soccer', name: 'Pro League (Belgium)' },
  { key: 'tur.1', sport: 'soccer', name: 'Super Lig (Turkey)' },
  { key: 'gre.1', sport: 'soccer', name: 'Super League (Greece)' },
  { key: 'aut.1', sport: 'soccer', name: 'Bundesliga (Austria)' },
  { key: 'den.1', sport: 'soccer', name: 'Superliga (Denmark)' },
  { key: 'nor.1', sport: 'soccer', name: 'Eliteserien (Norway)' },
  { key: 'swe.1', sport: 'soccer', name: 'Allsvenskan (Sweden)' },
  { key: 'bra.1', sport: 'soccer', name: 'Serie A (Brazil)' },
  { key: 'arg.1', sport: 'soccer', name: 'Liga Profesional (Argentina)' },
  { key: 'mex.1', sport: 'soccer', name: 'Liga MX (Mexico)' },
  { key: 'usa.1', sport: 'soccer', name: 'MLS (USA)' },
  { key: 'ksa.1', sport: 'soccer', name: 'Pro League (Saudi Arabia)' },
  { key: 'nba', sport: 'basketball', name: 'NBA' },
  { key: 'nfl', sport: 'football', name: 'NFL' },
  { key: 'nhl', sport: 'hockey', name: 'NHL' },
  { key: 'mlb', sport: 'baseball', name: 'MLB' },
];
const EUROPE = ['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'ned.1', 'por.1', 'sco.1', 'bel.1', 'tur.1', 'gre.1', 'aut.1', 'den.1', 'nor.1', 'swe.1'];
const CUPS = [
  { key: 'uefa.champions', sport: 'soccer', name: 'UEFA Champions League', from: EUROPE, table: true },
  { key: 'uefa.europa', sport: 'soccer', name: 'UEFA Europa League', from: EUROPE, table: true },
  { key: 'uefa.europa.conf', sport: 'soccer', name: 'UEFA Conference League', from: EUROPE, table: true },
  { key: 'eng.league_cup', sport: 'soccer', name: 'EFL Cup (England)', from: ['eng.1', 'eng.2', 'eng.3', 'eng.4'] },
  { key: 'eng.fa', sport: 'soccer', name: 'FA Cup (England)', from: ['eng.1', 'eng.2', 'eng.3', 'eng.4'] },
  { key: 'ita.coppa_italia', sport: 'soccer', name: 'Coppa Italia', from: ['ita.1', 'ita.2'] },
  { key: 'esp.copa_del_rey', sport: 'soccer', name: 'Copa del Rey (Spain)', from: ['esp.1', 'esp.2'] },
  { key: 'ger.dfb_pokal', sport: 'soccer', name: 'DFB-Pokal (Germany)', from: ['ger.1', 'ger.2'] },
];
// Leagues with a full last season of per-game records, used to fit the model's settings.
const TUNE = { soccer: ['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1'], basketball: ['nba'], football: ['nfl'], hockey: ['nhl'], baseball: ['mlb'] };

module.exports = { LEAGUES, CUPS, TUNE, SOCCER: LEAGUES.filter(l => l.sport === 'soccer').map(l => l.key) };
