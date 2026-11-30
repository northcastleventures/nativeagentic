// GitHub adapter over the operator's local `gh` login. Runs `gh` with execFile
// (no shell) and an environment without any Anthropic secret; bodies go on
// stdin, never in argv. The agent never sees any of this.
import { execFile as nodeExecFile } from "node:child_process";
import { childEnv } from "./keys.mjs";

export class GhError extends Error {}

/** "@palizad" -> "palizad". */
export function bareHandle(handle) {
  return String(handle).replace(/^@/, "");
}

export function createGh({ execFile = nodeExecFile, env = process.env } = {}) {
  const run = (args, { input, cwd } = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile("gh", args, { cwd, env: childEnv(env), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) {
          reject(new GhError(`gh ${args.slice(0, 2).join(" ")} failed: ${String(stderr || error.message).trim().split("\n").slice(-3).join(" | ")}`));
          return;
        }
        resolve(String(stdout).trim());
      });
      if (input !== undefined && child?.stdin) child.stdin.end(input);
    });

  return {
    run,
    /** Opens a pull request; returns its URL. Never merges, never enables auto-merge. */
    async createPr({ repo, base, head, title, body, reviewers = [], cwd }) {
      const args = ["pr", "create", "--repo", repo, "--base", base, "--head", head, "--title", title, "--body-file", "-"];
      for (const r of reviewers) args.push("--reviewer", bareHandle(r));
      const out = await run(args, { input: body, cwd });
      const url = out.split("\n").map((l) => l.trim()).find((l) => /^https:\/\/github\.com\/.+\/pull\/\d+$/.test(l));
      if (!url) throw new GhError("gh pr create did not print a pull request URL");
      return url;
    },
    /** { url, body, state } of a pull request named by URL, number or head branch. */
    async prView({ repo, ref, cwd }) {
      const out = await run(["pr", "view", String(ref), "--repo", repo, "--json", "url,body,state"], { cwd });
      return JSON.parse(out);
    },
    async editPrBody({ url, body, cwd }) {
      await run(["pr", "edit", url, "--body-file", "-"], { input: body, cwd });
    },
  };
}
