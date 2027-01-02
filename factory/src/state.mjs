// The little that GitHub cannot remember for the factory: when it was first
// started, what failed, and how many jobs ran today.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [10 * 60_000, 60 * 60_000];

export async function openState(path, now = () => new Date()) {
  let data;
  try {
    data = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    data = { since: now().toISOString().replace(/\.\d+Z$/, "Z"), failures: {}, day: "", jobs: 0 };
  }
  let writing = Promise.resolve();
  const save = () =>
    (writing = writing.then(async () => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(data, null, 2));
      await rename(`${path}.tmp`, path);
    }));
  const today = () => now().toISOString().slice(0, 10);
  await save();

  return {
    since: data.since,
    jobsToday: () => (data.day === today() ? data.jobs : 0),
    countJob() {
      data.jobs = this.jobsToday() + 1;
      data.day = today();
      return save();
    },
    mayTry(key) {
      const failure = data.failures[key];
      if (!failure) return true;
      if (failure.count >= MAX_ATTEMPTS) return false;
      return now().getTime() - Date.parse(failure.at) >= BACKOFF_MS[failure.count - 1];
    },
    /** Records a failure and says whether it was the last one allowed. */
    async failed(key, message) {
      const count = (data.failures[key]?.count ?? 0) + 1;
      data.failures[key] = { count, at: now().toISOString(), message };
      await save();
      return count >= MAX_ATTEMPTS;
    },
    succeeded(key) {
      delete data.failures[key];
      return save();
    },
  };
}
