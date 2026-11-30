// API keys for the commons runner.
//
// One Anthropic API key per brief, held in the macOS Keychain as a generic
// password: service `anthropic-commons-<brief-id>`, account `commons`. The admin
// key for cost reconciliation is service `anthropic-commons-admin`. The fallback
// is the ANTHROPIC_API_KEY environment variable, used only when the operator
// passes --key-from-env (CI or another host).
//
// A key is returned only to the caller. It is never printed, logged, written to
// disk, put in a child process's argv or environment, or included in an error.
import { execFile as nodeExecFile } from "node:child_process";

export const KEYCHAIN_ACCOUNT = "commons";
export const ADMIN_KEY_SERVICE = "anthropic-commons-admin";
export const ENV_KEY = "ANTHROPIC_API_KEY";
/** Environment variables that may hold a secret; child processes never get them. */
export const SECRET_ENV_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_ADMIN_KEY"];
export const REDACTED = "[REDACTED]";

/** Keychain service name for a brief's run key. */
export function runKeyService(briefId) {
  if (typeof briefId !== "string" || !/^\d{4}-\d{2}-\d{3}$/.test(briefId)) {
    throw new Error(`runKeyService: ${JSON.stringify(briefId)} is not a brief id`);
  }
  return `anthropic-commons-${briefId}`;
}

/** Promise wrapper around child_process.execFile that never echoes output in errors. */
function execFileQuiet(execFile, file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout) => {
      if (error) {
        // Only the exit code survives: stdout and stderr may hold the secret.
        const code = typeof error.code === "number" ? error.code : error.code ?? "unknown";
        reject(Object.assign(new Error(`${file} exited with code ${code}`), { exitCode: code }));
        return;
      }
      resolve(String(stdout));
    });
  });
}

/**
 * Reads a generic password from the macOS Keychain with
 * `security find-generic-password -s <service> -a <account> -w`.
 * Throws an error that names the service and account, never the output.
 */
export async function readKeychainSecret(service, { account = KEYCHAIN_ACCOUNT, execFile = nodeExecFile } = {}) {
  let out;
  try {
    out = await execFileQuiet(execFile, "security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      env: childEnv(process.env),
      maxBuffer: 64 * 1024,
    });
  } catch {
    throw new Error(`No Keychain generic password for service "${service}", account "${account}". Add it with Keychain Access or \`security add-generic-password -s ${service} -a ${account} -w\` (it prompts for the value).`);
  }
  const secret = out.replace(/\r?\n$/, "");
  if (secret.trim() === "") throw new Error(`The Keychain item for service "${service}" is empty.`);
  return secret;
}

/** The run key for a brief: Keychain by default, ANTHROPIC_API_KEY only with fromEnv. */
export async function readRunKey(briefId, { fromEnv = false, env = process.env, execFile } = {}) {
  if (fromEnv) {
    const value = env[ENV_KEY];
    if (typeof value !== "string" || value.trim() === "") throw new Error(`--key-from-env was passed but ${ENV_KEY} is not set.`);
    return value;
  }
  return readKeychainSecret(runKeyService(briefId), { execFile });
}

/** The admin key used by `reconcile` (Keychain only, or ANTHROPIC_ADMIN_KEY with fromEnv). */
export async function readAdminKey({ fromEnv = false, env = process.env, execFile } = {}) {
  if (fromEnv) {
    const value = env.ANTHROPIC_ADMIN_KEY;
    if (typeof value !== "string" || value.trim() === "") throw new Error("--key-from-env was passed but ANTHROPIC_ADMIN_KEY is not set.");
    return value;
  }
  return readKeychainSecret(ADMIN_KEY_SERVICE, { execFile });
}

/** A copy of `env` without any variable that may hold a secret. */
export function childEnv(env = process.env) {
  const out = { ...env };
  for (const name of SECRET_ENV_VARS) delete out[name];
  return out;
}

/**
 * Returns a function that replaces every given secret in a string with
 * [REDACTED]. Secrets shorter than 8 characters are ignored (they would match
 * ordinary text and none of ours are that short).
 */
export function makeRedactor(secrets = []) {
  const list = [];
  const redact = (value) => {
    let text = typeof value === "string" ? value : value instanceof Error ? value.message : String(value);
    for (const secret of list) text = text.split(secret).join(REDACTED);
    return text;
  };
  redact.add = (secret) => {
    if (typeof secret === "string" && secret.length >= 8 && !list.includes(secret)) list.push(secret);
  };
  for (const s of secrets) redact.add(s);
  return redact;
}
