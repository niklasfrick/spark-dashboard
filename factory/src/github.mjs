// The GitHub REST calls the factory makes. This is the only module that holds
// the token, apart from the push in git.mjs.

export function createGitHub({ api, repo, token, fetchImpl = fetch }) {
  async function request(method, path, body) {
    const response = await fetchImpl(`${api}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "spark-dashboard-factory",
        "x-github-api-version": "2022-11-28",
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const error = new Error(`GitHub ${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
      error.status = response.status;
      throw error;
    }
    return text ? JSON.parse(text) : null;
  }

  async function all(path, pick = (page) => page) {
    const items = [];
    for (let page = 1; ; page++) {
      const separator = path.includes("?") ? "&" : "?";
      const batch = pick(await request("GET", `${path}${separator}per_page=100&page=${page}`));
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  }

  const base = `/repos/${repo}`;
  return {
    login: async () => (await request("GET", "/user")).login,
    openIssuesAndPulls: () => all(`${base}/issues?state=open`),
    openPulls: () => all(`${base}/pulls?state=open`),
    comments: (number) => all(`${base}/issues/${number}/comments`),
    reviews: (number) => all(`${base}/pulls/${number}/reviews`),
    reviewComments: (number) => all(`${base}/pulls/${number}/comments`),
    workflowRuns: (sha) => all(`${base}/actions/runs?head_sha=${sha}`, (page) => page.workflow_runs),
    jobs: (runId) => all(`${base}/actions/runs/${runId}/jobs`, (page) => page.jobs),
    comment: (number, body) => request("POST", `${base}/issues/${number}/comments`, { body }),
    review: (number, sha, body) =>
      request("POST", `${base}/pulls/${number}/reviews`, { commit_id: sha, body, event: "COMMENT" }),
    addLabels: (number, labels) => request("POST", `${base}/issues/${number}/labels`, { labels }),
    removeLabel: (number, label) =>
      request("DELETE", `${base}/issues/${number}/labels/${encodeURIComponent(label)}`).catch((error) => {
        if (error.status !== 404) throw error;
      }),
    openPull: (pull) => request("POST", `${base}/pulls`, pull),
  };
}
