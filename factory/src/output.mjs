// What agents may hand back, and how it is made safe to publish. An agent never
// talks to GitHub: it returns one of these shapes and the factory posts it.

const text = { type: "string", minLength: 1 };
const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const SCHEMAS = {
  triage: object({
    category: { enum: ["bug", "enhancement", "documentation", "question"] },
    outcome: { enum: ["needs-info", "ready-for-agent", "ready-for-human", "wontfix"] },
    comment: text,
  }),
  review: object({
    verdict: { enum: ["looks-good", "changes-needed", "needs-info"] },
    summary: text,
    findings: {
      type: "array",
      items: object({
        severity: { enum: ["blocking", "suggestion"] },
        location: text,
        title: text,
        detail: text,
      }),
    },
    questions: { type: "array", items: text },
  }),
  implement: object({
    outcome: { enum: ["done", "blocked"] },
    title: text,
    body: text,
    userTest: { type: "string" },
  }),
};
SCHEMAS.revise = SCHEMAS.implement;

const COMMIT = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore)(\([\w./, -]+\))?!?: \S.*$/;
export const isConventional = (subject) => COMMIT.test(subject);

// Paths an agent may not change: what it runs under, and what release-please owns.
const PROTECTED = [/^\.github\//, /^factory\//, /^CLAUDE\.md$/, /^\.claude\//, /^CHANGELOG\.md$/, /^\.release-please-manifest\.json$/, /^release-please-config\.json$/];

export function commitProblems({ subjects, files }) {
  const problems = [];
  if (!subjects.length) problems.push("there are no commits");
  for (const subject of subjects) {
    if (!isConventional(subject)) problems.push(`not a Conventional Commit: "${subject}"`);
  }
  for (const file of files) {
    if (PROTECTED.some((pattern) => pattern.test(file))) problems.push(`changes a protected file: ${file}`);
  }
  return problems;
}

/**
 * Makes an agent's Markdown safe to post: no HTML comments (they could forge a
 * marker), no @mentions outside code, and a refusal if it contains a secret.
 */
export function publishable(markdown, secrets) {
  for (const secret of secrets) {
    if (secret && markdown.includes(secret)) throw new Error("The agent's output contains a credential; not posting it");
  }
  return markdown
    .replace(/<!--/g, "&lt;!--")
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, index) => (index % 2 ? part : part.replace(/(^|[^\w`])@(?=\w)/g, "$1@\u200b")))
    .join("");
}

export function renderReview({ verdict, summary, findings, questions }) {
  const heading = {
    "looks-good": "No blocking findings",
    "changes-needed": "Changes needed",
    "needs-info": "More information needed",
  }[verdict];
  const section = (title, items) => (items.length ? `\n\n### ${title}\n\n${items.join("\n")}` : "");
  const finding = (f) => `- **${f.title}** (\`${f.location}\`): ${f.detail}`;
  return (
    `## ${heading}\n\n${summary}` +
    section("Blocking", findings.filter((f) => f.severity === "blocking").map(finding)) +
    section("Suggestions", findings.filter((f) => f.severity === "suggestion").map(finding)) +
    section("Questions", questions.map((q) => `- ${q}`))
  );
}
