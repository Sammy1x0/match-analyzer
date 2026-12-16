// Match Analyzer update timer, for a free Cloudflare Worker with a Cron Trigger.
// GitHub's own timer skips most of its runs, so this asks GitHub to run "Update data and deploy
// site" on Cloudflare's timer instead. Set-up steps: README.md, "Keeping it running".
//
// It needs one Secret on the Worker, named GITHUB_TOKEN: a fine-grained GitHub token for the
// match-analyzer repository only, with the permission "Actions: Read and write".
// Nothing secret is written in this file; never paste the token in here.

const REPO = 'Sammy1x0/match-analyzer';
const WORKFLOW = 'pages.yml';

function github(env, path, options = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'match-analyzer-timer', // GitHub refuses requests without one
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
}

export default {
  // Runs on the Cron Trigger: start the update on the main branch.
  // An error here shows as a failed run under the Worker's Cron Events.
  async scheduled(controller, env, ctx) {
    if (!env.GITHUB_TOKEN) throw new Error('The GITHUB_TOKEN secret is missing');
    const r = await github(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      body: JSON.stringify({ ref: 'main' }),
    });
    if (!r.ok) throw new Error(`GitHub refused (HTTP ${r.status}): ${(await r.text()).slice(0, 300)}`);
  },

  // Opening the Worker's web address only CHECKS things; it never starts an update, so a
  // stranger who finds the address can't run up updates. It shows whether the token works and
  // the last few updates, so you can see the timer's runs arriving.
  async fetch(request, env) {
    const page = (lines, status = 200) => new Response(lines.join('\n'), { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    if (!env.GITHUB_TOKEN) return page(['Not working yet: add the Secret named GITHUB_TOKEN under the Worker\'s Settings.'], 500);
    const r = await github(env, `/actions/workflows/${WORKFLOW}/runs?per_page=8`);
    if (!r.ok) return page([`Not working: GitHub refused the token (HTTP ${r.status}).`, 'Check it is for the match-analyzer repository, has "Actions: Read and write", and has not expired.'], 500);
    const runs = (await r.json()).workflow_runs || [];
    const who = { workflow_dispatch: 'timer or started by hand', push: 'code change', schedule: 'GitHub timer' };
    return page([
      'Token works. Last updates (UTC):',
      ...runs.map(x => `${x.created_at.replace('T', ' ').slice(0, 16)}  ${x.conclusion || x.status}  (${who[x.event] || x.event})`),
      '',
      'The timer\'s own runs are listed under the Worker: Settings > Trigger Events > View events.',
    ]);
  },
};
