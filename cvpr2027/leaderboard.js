(() => {
  const panel = document.querySelector('#leaderboard');
  // Reloading a link from a result email can restore the page with its details closed.
  function revealGuide() {
    if (location.hash === '#rules' || location.hash === '#scoring') {
      document.querySelector(location.hash).closest('details').open = true;
    }
  }
  revealGuide();
  window.addEventListener('hashchange', revealGuide);
  document.querySelector('nav a[href="#leaderboard"]')?.addEventListener('click', () => {
    panel.open = true;
  });
  const endpoint = panel.dataset.url;
  const live = window.l2sRegistration?.LIVE_LEADERBOARD_ENABLED === true;
  if (!live && !endpoint) return;

  async function entries() {
    if (live) {
      const { publishedEntries } = await import('./assets/leaderboard-data.js');
      return publishedEntries();
    }
    const response = await fetch(endpoint, {credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error('Leaderboard unavailable');
    return response.json();
  }
  const status = panel.querySelector('#board-status');
  let loading = false;
  async function refresh() {
    if (!panel.open || loading) return;
    loading = true;
    status.textContent = 'Loading development scores…';
    try {
      const teams = await entries();
      const body = document.createElement('tbody');
      const seen = new Set();
      let previous = Infinity;
      let place = 0;
      const number = n => {
        if (!Number.isFinite(n)) throw new Error('Missing score');
        return n.toFixed(4);
      };
      for (const [i, team] of teams.entries()) {
        const {score, ap, relative_gap, method, training_data, pretrained} = team;
        if (seen.has(team.team) || score > previous || !Number.isFinite(score) ||
            ![team.team,team.name,method,training_data,pretrained].every(s => typeof s === 'string' && s.trim())) {
          throw new Error('Invalid leaderboard');
        }
        seen.add(team.team);
        if (score !== previous) place = i + 1;
        previous = score;
        const row = body.insertRow();
        for (const value of [place, team.team + " · " + team.name, score.toFixed(2), ...[4,6,8].map(b => number(ap[b])),
            ...[4,6,8].map(b => number(relative_gap[b])), method, training_data, pretrained]) {
          row.insertCell().textContent = value;
        }
      }
      panel.querySelector('table[aria-label="Development leaderboard"] tbody').replaceWith(body);
      status.textContent = teams.length ? 'Best entry per team. Reopen this section to refresh.' :
        'No team has a score yet.';
    } catch (error) {
      status.textContent = 'Live team scores could not load. Allow Google services and reopen this section to retry. The organizer baseline is shown below.';
      console.error(error);
    } finally {
      loading = false;
    }
  }
  panel.addEventListener('toggle', refresh);
  refresh();
})();
