# Pick history

Written automatically by the site's update (history.js on the main branch), every 15 minutes.

- `picks/YYYY-MM-DD.json`: every match that kicks off that day (UTC), keyed `competition:event id`.
- Each match is **locked** before it starts: the site's picks, chances, expected score, the bookmaker's
  prices and who the model expected to play, exactly as the site showed them at that moment. It is locked
  again on each update until kick-off, then never changed.
- After the match it is **graded** (`st: "done"`, `sc` = score, `ok` and each pick's `w` = right or wrong)
  and **reviewed** (`rv`: where it went wrong). A match that was not played is marked `st: "void"`.

Do not edit these files by hand: the update refuses to save if it finds fewer matches than before.
