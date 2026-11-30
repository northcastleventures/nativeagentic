// Patch validation (pure). The agent's patch is untrusted output: before the
// runner applies it, it must be a text git diff, within the size limit, and
// touch no protected path. `git apply --check` against the pinned commit is the
// git adapter's job; this module only reads the text.

export const DEFAULT_MAX_PATCH_BYTES = 1024 * 1024;
export const MAX_SUMMARY_BYTES = 32 * 1024;

/**
 * Paths the runner never changes, in any target repository: the ledger, the
 * briefs and the specifications, CI and agent configuration, the people list,
 * the contribution policy and the licences. Matched without case, because the
 * operator's file system may not distinguish case.
 */
export const PROTECTED_DIRS = ["ledger/", "briefs/", "specs/", ".github/", ".claude/", ".git/", ".githooks/", ".husky/"];
export const PROTECTED_FILES = [
  "MAINTAINERS",
  "CONTRIBUTING.md",
  "NOTICE",
  // Hook managers' configuration: code the operator's git would run outside the sandbox.
  "lefthook.yml",
  "lefthook.yaml",
  ".lefthook.yml",
  ".lefthook.yaml",
  "lefthook-local.yml",
  ".pre-commit-config.yaml",
];
export const PROTECTED_PREFIXES = ["LICENSE"];

/** Undoes git's C-style quoting of a path ("a/foo\tbar" with quotes). */
export function unquoteGitPath(text) {
  if (!text.startsWith('"')) return text;
  const inner = text.slice(1, text.endsWith('"') ? -1 : undefined);
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = inner[i + 1];
    const simple = { n: 10, t: 9, r: 13, '"': 34, "\\": 92, a: 7, b: 8, f: 12, v: 11 };
    if (next in simple) {
      bytes.push(simple[next]);
      i += 1;
    } else if (/[0-7]/.test(next ?? "")) {
      const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
      bytes.push(parseInt(oct, 8));
      i += oct.length;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Strips one leading "a/" or "b/" (git's -p1 prefix). */
function stripPrefix(path) {
  if (path === "/dev/null") return null;
  return path.replace(/^[ab]\//, "");
}

/** Splits `a/x b/y` from a `diff --git` header, quoted or not. */
function headerPaths(rest) {
  const tokens = [];
  let i = 0;
  while (i < rest.length) {
    if (rest[i] === " ") {
      i += 1;
      continue;
    }
    if (rest[i] === '"') {
      let j = i + 1;
      while (j < rest.length && !(rest[j] === '"' && rest[j - 1] !== "\\")) j += 1;
      tokens.push(unquoteGitPath(rest.slice(i, j + 1)));
      i = j + 1;
    } else {
      // Unquoted: paths may contain spaces; split at " b/" when there are two tokens.
      const bAt = rest.indexOf(" b/", i);
      if (tokens.length === 0 && bAt !== -1) {
        tokens.push(rest.slice(i, bAt));
        i = bAt + 1;
      } else {
        tokens.push(rest.slice(i));
        break;
      }
    }
  }
  return tokens;
}

/**
 * Reads a git diff's file sections. Returns
 * { files:[{paths:Set, binary, modes:[...]}], binary, notGitDiff, preamble }.
 * `preamble` counts the non-blank lines before the first `diff --git` header:
 * `git apply` also applies plain unified-diff sections there, which this reader
 * would not see, so any such line rejects the patch.
 */
export function parsePatch(text) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let current = null;
  let binary = false;
  let preamble = 0;
  const add = (p) => {
    if (current && p) current.paths.add(p);
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      current = { paths: new Set(), binary: false, modes: [] };
      files.push(current);
      for (const token of headerPaths(line.slice("diff --git ".length))) add(stripPrefix(token));
      continue;
    }
    if (!current) {
      if (line.trim() !== "") preamble += 1;
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      const raw = line.slice(4).replace(/\t.*$/, "");
      add(stripPrefix(unquoteGitPath(raw)));
    } else if (/^(rename|copy) (from|to|old|new) /.test(line)) {
      // git apply also reads "rename old"/"rename new" as "rename from"/"rename to".
      add(unquoteGitPath(line.replace(/^(rename|copy) (from|to|old|new) /, "")));
    } else if (/^(new file mode|deleted file mode|old mode|new mode) /.test(line)) {
      current.modes.push(line.split(" ").at(-1));
    } else if (line === "GIT binary patch" || /^Binary files .* differ$/.test(line)) {
      current.binary = true;
      binary = true;
    }
  }
  const nonEmpty = lines.some((l) => l.trim() !== "");
  return { files, binary, notGitDiff: nonEmpty && files.length === 0, preamble };
}

/** Why a path may not be touched, or null. */
export function protectedPathReason(path) {
  const p = String(path);
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return "is an absolute path";
  const segments = p.split("/");
  if (segments.includes("..")) return "leaves the repository (..)";
  if (segments.some((s) => s.toLowerCase() === ".git")) return "is inside .git";
  const lower = p.toLowerCase();
  for (const dir of PROTECTED_DIRS) {
    const d = dir.toLowerCase();
    if (lower.startsWith(d) || lower === d.slice(0, -1)) return `is under ${dir}, which the runner never changes`;
  }
  for (const file of PROTECTED_FILES) if (lower === file.toLowerCase()) return `is ${file}, which the runner never changes`;
  for (const prefix of PROTECTED_PREFIXES) if (lower.startsWith(prefix.toLowerCase())) return `is a licence file (${prefix}*), which the runner never changes`;
  return null;
}

/**
 * Validates the agent's patch text. Returns
 * { status: "none" | "ok" | "rejected", reasons:[...], paths:[...], bytes }.
 * "none" means no patch (missing or only whitespace).
 */
export function validatePatch(text, { maxBytes = DEFAULT_MAX_PATCH_BYTES } = {}) {
  if (text === null || text === undefined || String(text).trim() === "") return { status: "none", reasons: [], paths: [], bytes: 0 };
  const bytes = Buffer.byteLength(String(text), "utf8");
  const reasons = [];
  if (bytes > maxBytes) reasons.push(`the patch is ${bytes} bytes, over the ${maxBytes}-byte limit`);
  if (String(text).includes("\u0000")) reasons.push("the patch contains NUL bytes");
  const parsed = parsePatch(text);
  if (parsed.notGitDiff) reasons.push("the output is not a git diff (no `diff --git` header)");
  else if (parsed.preamble) reasons.push(`the patch has ${parsed.preamble} line(s) before its first \`diff --git\` header; every section must be a git diff`);
  if (parsed.binary) reasons.push("the patch contains a binary change");
  const paths = [...new Set(parsed.files.flatMap((f) => [...f.paths]))].sort();
  for (const path of paths) {
    const why = protectedPathReason(path);
    if (why) reasons.push(`${path} ${why}`);
  }
  for (const file of parsed.files) {
    for (const mode of file.modes) {
      if (mode === "120000") reasons.push(`${[...file.paths][0]} is a symbolic link`);
      if (mode === "160000") reasons.push(`${[...file.paths][0]} is a submodule`);
    }
  }
  return { status: reasons.length ? "rejected" : "ok", reasons: [...new Set(reasons)], paths, bytes };
}

/**
 * `git apply --numstat -z` output -> [{ path, binary }], one entry per path git
 * itself will touch (both sides of a rename or copy). Also reads the plain
 * newline form. This is the authoritative path list: it covers every section
 * git applies, whatever the text reader made of the patch.
 */
export function numstatEntries(numstat) {
  const text = String(numstat);
  const out = [];
  if (text.includes("\0")) {
    const tokens = text.split("\0");
    for (let i = 0; i < tokens.length; i += 1) {
      const m = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[i]);
      if (!m) continue;
      const binary = m[1] === "-" && m[2] === "-";
      if (m[3] === "") {
        // A rename or copy: the old and new paths follow as their own tokens.
        for (const path of [tokens[i + 1], tokens[i + 2]]) if (path) out.push({ path, binary });
        i += 2;
      } else out.push({ path: m[3], binary });
    }
    return out;
  }
  for (const line of text.split("\n")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (m) out.push({ path: m[3], binary: m[1] === "-" && m[2] === "-" });
  }
  return out;
}

/** Paths with binary changes, from `git apply --numstat` output. */
export function binaryPathsFromNumstat(numstat) {
  return numstatEntries(numstat)
    .filter((e) => e.binary)
    .map((e) => e.path);
}

/**
 * Reasons to reject, from the paths staged after `git apply --index`, listed by
 * `git diff --cached --no-renames --name-only -z` (a rename shows as a delete of
 * its source and an add of its destination). This is the last check before the
 * commit, and it does not depend on reading git's patch header syntax.
 */
export function stagedPathReasons(stagedPaths) {
  const reasons = [];
  for (const path of stagedPaths) {
    const why = protectedPathReason(path);
    if (why) reasons.push(`${path} ${why} (staged by git apply)`);
  }
  return [...new Set(reasons)];
}

/** Reasons to reject, from the paths git reports it will touch (numstat). */
export function numstatReasons(numstat) {
  const reasons = [];
  for (const { path, binary } of numstatEntries(numstat)) {
    const why = protectedPathReason(path);
    if (why) reasons.push(`${path} ${why} (reported by git apply --numstat)`);
    if (binary) reasons.push(`${path} is a binary change`);
  }
  return [...new Set(reasons)];
}

/**
 * Makes agent-written text safe to quote in a pull request body: no @mentions
 * that notify people and no #123 references or closing keywords that link or
 * close issues. A zero-width space breaks each one; the text stays readable.
 */
export function neutralizeForGitHub(text, { maxBytes = MAX_SUMMARY_BYTES } = {}) {
  let out = String(text ?? "").replace(/\r\n/g, "\n");
  if (Buffer.byteLength(out, "utf8") > maxBytes) out = `${Buffer.from(out, "utf8").subarray(0, maxBytes).toString("utf8")}\n[truncated by the runner]`;
  return out
    .replace(/@(?=[A-Za-z0-9])/g, "@\u200b")
    .replace(/#(?=\d)/g, "#\u200b")
    .replace(/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#/g, "$1\u200b#")
    .replace(/https?:\/\//gi, (m) => `${m.slice(0, -3)}\u200b://`)
    .replace(/~~~/g, "~\u200b~~");
}
