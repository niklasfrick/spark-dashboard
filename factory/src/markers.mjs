// The factory keeps its progress on GitHub itself: each thing it posts ends in
// a hidden marker. Only markers in the factory's own posts count, so nobody
// else can write one that makes it skip or repeat work.

const PATTERN = /<!-- factory:(\w+)((?: [\w-]+=[\w.-]+)*) -->/;

export function marker(kind, fields = {}) {
  const pairs = Object.entries(fields).map(([key, value]) => ` ${key}=${value}`);
  return `<!-- factory:${kind}${pairs.join("")} -->`;
}

/** The factory's own posts of one kind, oldest first. */
export function ownMarkers(posts, login, kind) {
  return posts
    .filter((post) => post.user?.login === login)
    .flatMap((post) => {
      const match = PATTERN.exec(post.body ?? "");
      if (!match || match[1] !== kind) return [];
      const fields = Object.fromEntries(match[2].trim().split(" ").filter(Boolean).map((p) => p.split("=")));
      return [{ ...fields, at: post.created_at ?? post.submitted_at, body: post.body }];
    });
}
