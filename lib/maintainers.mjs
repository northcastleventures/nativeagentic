// MAINTAINERS: one person per line, `@handle  Name  role-notes`, fields separated
// by two or more spaces or a tab. Lines starting with `#` and blank lines are ignored.
import { existsSync, readFileSync } from "node:fs";

export const HANDLE = /^@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/** Parses MAINTAINERS text. Returns { entries:[{handle,name,notes,lineNo}], handles:Set, errors:[{lineNo,message}] }. */
export function parseMaintainers(text) {
  const entries = [];
  const errors = [];
  const handles = new Set();
  const seen = new Set();
  String(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .forEach((line, index) => {
      const lineNo = index + 1;
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#")) return;
      const [handle, name = null, ...rest] = trimmed.split(/\t+|\s{2,}/);
      if (!HANDLE.test(handle)) {
        errors.push({ lineNo, message: `"${handle}" is not an @handle` });
        return;
      }
      if (seen.has(handle.toLowerCase())) {
        errors.push({ lineNo, message: `${handle} is listed twice` });
        return;
      }
      seen.add(handle.toLowerCase());
      handles.add(handle);
      entries.push({ handle, name, notes: rest.length ? rest.join("  ") : null, lineNo });
    });
  return { entries, handles, errors };
}

/** Reads and parses a MAINTAINERS file; a missing file gives no handles and one error. */
export function readMaintainers(path) {
  if (!existsSync(path)) return { entries: [], handles: new Set(), errors: [{ lineNo: 0, message: `${path} does not exist` }] };
  return parseMaintainers(readFileSync(path, "utf8"));
}

/** True when `handle` is listed (case-insensitive). Accepts a parse result, a Set or an array. */
export function isMaintainer(maintainers, handle) {
  if (typeof handle !== "string" || !maintainers) return false;
  const list = maintainers instanceof Set || Array.isArray(maintainers) ? [...maintainers] : [...(maintainers.handles ?? [])];
  return list.some((h) => typeof h === "string" && h.toLowerCase() === handle.toLowerCase());
}
