import { spawn } from "node:child_process";

/** Runs a program without a shell. Kills its whole process group on timeout. */
export function exec(command, args, { cwd, env, uid, input = "", timeoutMs = 300_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      ...(uid == null ? {} : { uid, gid: uid }),
    });
    const out = { stdout: "", stderr: "" };
    let timedOut = false;
    const killGroup = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    for (const stream of ["stdout", "stderr"]) {
      child[stream].setEncoding("utf8").on("data", (chunk) => (out[stream] += chunk));
    }
    child.stdin.on("error", () => {}); // The program may exit before it reads its input.
    child.stdin.end(input);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${command} timed out after ${timeoutMs / 60_000} minutes`));
      resolve({ code, ...out });
    });
  });
}

export async function run(command, args, options) {
  const result = await exec(command, args, options);
  if (result.code !== 0) {
    throw new Error(`${command} ${args[0]} exited with ${result.code}: ${result.stderr.slice(-800)}`);
  }
  return result.stdout;
}
