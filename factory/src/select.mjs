// Decides what to work on. Pure functions over what GitHub returned, so every
// rule here is testable without a network.

import { ownMarkers } from "./markers.mjs";

export const STATE_LABELS = ["needs-triage", "needs-info", "ready-for-agent", "ready-for-human", "wontfix"];

/** On a pull request that a person should try in a running dashboard. */
export const USER_TEST = "user-test";

const FACTORY_BRANCH = /^[a-z]+\/issue-(\d+)(?:-\d+)?$/;

const labelsOf = (item) => item.labels.map((label) => label.name);
const isMaintainer = (user, ctx) => ctx.maintainers.includes(user?.login?.toLowerCase());
const isFrom = (user, author, ctx) => user?.login === author.login || isMaintainer(user, ctx);

/** Posts that answer the factory: by the author or a maintainer, and not its own. */
function repliesSince(posts, at, author, ctx) {
  return posts.some(
    (post) =>
      (post.created_at ?? post.submitted_at) > at &&
      isFrom(post.user, author, ctx) &&
      !/<!-- factory:/.test(post.body ?? ""),
  );
}

export function needsTriage(issue, comments, ctx) {
  const labels = labelsOf(issue);
  const last = ownMarkers(comments, ctx.login, "triage").at(-1);
  const blocked = ownMarkers(comments, ctx.login, "blocked").at(-1);
  const asked = [last, blocked].filter(Boolean).map((m) => m.at).sort().at(-1);

  if (labels.includes("needs-info")) {
    return Boolean(asked) && repliesSince(comments, asked, issue.user, ctx);
  }
  if (labels.includes("needs-triage")) return !last;
  if (labels.some((label) => STATE_LABELS.includes(label))) return false;
  return !last && issue.created_at >= ctx.since;
}

export function needsReview(pull, comments, reviews, ctx) {
  const labels = labelsOf(pull);
  if (pull.draft || labels.some((label) => label.startsWith("autorelease:"))) return false;
  const last = ownMarkers(reviews, ctx.login, "review").at(-1);
  if (!last) return pull.created_at >= ctx.since || labels.includes("needs-triage") || labels.includes(USER_TEST);
  if (last.sha !== pull.head.sha) return true;
  return last.verdict === "needs-info" && repliesSince([...comments, ...reviews], last.at, pull.user, ctx);
}

/** The issue a factory pull request belongs to, or null for anyone else's. */
export function factoryIssue(pull, ctx) {
  if (pull.user.login !== ctx.login || pull.head.repo?.full_name !== ctx.repo) return null;
  const match = FACTORY_BRANCH.exec(pull.head.ref);
  return match ? Number(match[1]) : null;
}

export function needsImplementation(issue, pulls, ctx) {
  return (
    labelsOf(issue).includes("ready-for-agent") &&
    !issue.assignees?.length &&
    !pulls.some((pull) => factoryIssue(pull, ctx) === issue.number)
  );
}

/**
 * Why a factory pull request should be changed, or null. A maintainer's ask
 * always counts. CI and the factory's own review stop after `maxReviseRounds`,
 * so two agents cannot argue forever.
 */
export function revisionReason(pull, { comments, reviews, failedJobs }, ctx) {
  if (factoryIssue(pull, ctx) === null) return null;
  const rounds = ownMarkers(comments, ctx.login, "revise");
  const since = rounds.at(-1)?.at ?? pull.created_at;

  const asks = [
    ...comments.filter((c) => /^\/factory\b(?! test\b)/.test(c.body ?? "")),
    ...reviews.filter((r) => r.state === "CHANGES_REQUESTED"),
  ].filter((post) => isMaintainer(post.user, ctx) && (post.created_at ?? post.submitted_at) > since);
  if (asks.length) return { kind: "maintainer", asks: asks.map((a) => a.body) };

  if (rounds.filter((r) => r.kind === "auto").length >= ctx.maxReviseRounds) return null;
  if (rounds.at(-1)?.sha === pull.head.sha) return null;
  if (failedJobs.length) return { kind: "auto", failedJobs };
  const review = ownMarkers(reviews, ctx.login, "review").at(-1);
  if (review?.sha === pull.head.sha && review.verdict === "changes-needed") {
    return { kind: "auto", review: review.body };
  }
  return null;
}

/**
 * What the implementer may read about an issue. For an issue from outside, it
 * gets the factory's brief and the maintainers' comments, never the outsider's
 * own text: the maintainer approved the brief, and the original can be edited
 * after that approval.
 */
export function implementationInput(issue, comments, ctx) {
  const trusted = comments.filter(
    (c) => isMaintainer(c.user, ctx) || (c.user?.login === ctx.login && /<!-- factory:triage/.test(c.body ?? "")),
  );
  const input = { number: issue.number, comments: trusted.map(({ user, body }) => ({ author: user.login, body })) };
  return isMaintainer(issue.user, ctx) ? { ...input, title: issue.title, body: issue.body } : input;
}

/** Triage outcome to label. An outsider's issue is only ever recommended for an agent. */
export function triageLabel(outcome, author, ctx) {
  if (outcome === "ready-for-agent" && !isMaintainer(author, ctx)) return "needs-triage";
  if (outcome === "wontfix") return "ready-for-human";
  return outcome;
}
