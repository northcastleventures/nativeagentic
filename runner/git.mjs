// git adapter. Every call runs `git` with execFile (no shell) and an
// environment without any secret variable. The run flow receives this adapter
// as a dependency, so tests replace it with a fake.
import { execFile as nodeExecFile } from "node:child_process";
import { childEnv } from "./keys.mjs";

/** The identity every runner commit uses (a GitHub-linked address). */
export const COMMIT_NAME = "palizadeh";
export const COMMIT_EMAIL = "17595638+palizadeh@users.noreply.github.com";

export class GitError extends Error {}

/**
 * Options on every git call: no hooks and no fsmonitor command. The work
 * worktree holds the agent's patch, and a hooks path relative to the worktree
 * (`.githooks`, `.husky`) would let that patch run code here, outside the
 * sandbox, with the operator's GitHub login.
 */
export const SAFE_GIT_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

/** The git subcommand in an argv that may start with `-c key=value` pairs. */
function subcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-c") i += 1;
    else return args[i];
  }
  return "";
}

/** "https://github.com/o/n.git" or "git@github.com:o/n.git" -> "o/n"; null otherwise. */
export function repoFromRemoteUrl(url) {
  const m = String(url).trim().match(/github\.com[:/]+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export function createGit({ execFile = nodeExecFile, env = process.env } = {}) {
  const run = (args, { cwd, input, encoding = "utf8", allowFail = false } = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile("git", [...SAFE_GIT_CONFIG, ...args], { cwd, env: childEnv(env), encoding, maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error && !allowFail) {
          reject(new GitError(`git ${subcommand(args)} failed: ${String(stderr || error.message).trim().split("\n").slice(-3).join(" | ")}`));
          return;
        }
        resolve({ ok: !error, stdout, stderr: String(stderr ?? "") });
      });
      if (input !== undefined && child?.stdin) child.stdin.end(input);
    });
  const out = async (args, opts) => String((await run(args, opts)).stdout).trim();

  return {
    run,
    async fetch({ cwd, remote = "origin" }) {
      await run(["fetch", "--quiet", remote], { cwd });
    },
    async revParse({ cwd, ref }) {
      return out(["rev-parse", "--verify", `${ref}^{commit}`], { cwd });
    },
    async remoteRepo({ cwd, remote = "origin" }) {
      return repoFromRemoteUrl(await out(["remote", "get-url", remote], { cwd }));
    },
    /** File names directly under `dir` at `ref` (empty when the directory does not exist). */
    async listTree({ cwd, ref, dir }) {
      const r = await run(["ls-tree", "--name-only", `${ref}:${dir}`], { cwd, allowFail: true });
      return r.ok ? String(r.stdout).split("\n").filter(Boolean) : [];
    },
    /** A file's text at `ref`, or null when it does not exist there. */
    async showFile({ cwd, ref, path }) {
      const r = await run(["show", `${ref}:${path}`], { cwd, allowFail: true });
      return r.ok ? String(r.stdout) : null;
    },
    async remoteBranchExists({ cwd, branch, remote = "origin" }) {
      const r = await out(["ls-remote", "--heads", remote, `refs/heads/${branch}`], { cwd });
      return r !== "";
    },
    /** Adds a worktree at `base`: on a new branch when `branch` is given, detached otherwise. */
    async worktreeAdd({ cwd, path, branch, base }) {
      await run(branch ? ["worktree", "add", "--quiet", "-b", branch, path, base] : ["worktree", "add", "--quiet", "--detach", path, base], { cwd });
    },
    async worktreeRemove({ cwd, path }) {
      await run(["worktree", "remove", "--force", path], { cwd, allowFail: true });
    },
    /** Writes a gzipped tarball of `ref` to `out`. */
    async archive({ cwd, ref, out: file }) {
      await run(["archive", "--format=tar.gz", "-o", file, ref], { cwd });
    },
    /** { ok, error } from `git apply --check`. */
    async applyCheck({ cwd, patchPath }) {
      const r = await run(["apply", "--check", "--whitespace=nowarn", patchPath], { cwd, allowFail: true });
      return { ok: r.ok, error: r.ok ? null : r.stderr.trim().split("\n").slice(0, 5).join(" | ") };
    },
    /** `git apply --numstat -z`: every path git will touch, NUL-separated. */
    async applyNumstat({ cwd, patchPath }) {
      return String((await run(["apply", "--numstat", "-z", patchPath], { cwd })).stdout);
    },
    async apply({ cwd, patchPath }) {
      await run(["apply", "--index", "--whitespace=nowarn", patchPath], { cwd });
    },
    /**
     * Every path staged relative to `base`, with renames split into a delete
     * and an add, so both sides of a rename are listed.
     */
    async stagedPaths({ cwd, base }) {
      const text = String((await run(["diff", "--cached", "--no-renames", "--name-only", "-z", base, "--"], { cwd })).stdout);
      return text.split("\0").filter(Boolean);
    },
    /** Commits `paths` (or everything staged) as the runner identity. Returns the new SHA. */
    async commit({ cwd, paths = [], message }) {
      if (paths.length) await run(["add", "--", ...paths], { cwd });
      await run(["-c", `user.name=${COMMIT_NAME}`, "-c", `user.email=${COMMIT_EMAIL}`, "commit", "--quiet", "--no-verify", "-F", "-"], { cwd, input: message });
      return out(["rev-parse", "HEAD"], { cwd });
    },
    /** Pushes `from` (default: the local branch of the same name) to `branch` on the remote; never forces. */
    async push({ cwd, branch, from = branch, remote = "origin" }) {
      await run(["push", "--quiet", "--no-verify", ...(from === branch ? ["-u"] : []), remote, `${from}:refs/heads/${branch}`], { cwd });
    },
    async currentBranch({ cwd }) {
      return out(["rev-parse", "--abbrev-ref", "HEAD"], { cwd });
    },
    async localBranchExists({ cwd, branch }) {
      return (await run(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd, allowFail: true })).ok;
    },
    async switchBranch({ cwd, branch, create = false, base }) {
      await run(create ? ["switch", "-c", branch, base] : ["switch", branch], { cwd });
    },
  };
}
