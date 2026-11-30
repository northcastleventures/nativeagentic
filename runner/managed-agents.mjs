// Claude Managed Agents: request builders (pure) and an adapter over an
// injected `@anthropic-ai/sdk` client. Method and parameter names follow the
// SDK 1.14 type definitions under client.beta.* (environments, agents, sessions,
// sessions.events, files).
//
// Nothing secret enters the session: no environment variables, no vault, no
// GitHub token, no MCP server. The repository arrives as a read-only file
// resource; the agent's only output is files in /mnt/session/outputs.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sectionText } from "../lib/brief.mjs";

export const MODEL = "claude-opus-5-5";
export const MANAGED_AGENTS_BETA = "managed-agents-2026-04-01";
/** Where the tarball is mounted; file mount paths are rooted at /mnt/session/uploads/. */
export const TARBALL_MOUNT = "/repo.tar.gz";
export const TARBALL_PATH_IN_SESSION = "/mnt/session/uploads/repo.tar.gz";
export const OUTPUT_PATCH = "patch.diff";
export const OUTPUT_SUMMARY = "summary.md";

const HERE = dirname(fileURLToPath(import.meta.url));
export const AGENT_SYSTEM_FILE = join(HERE, "agent-system.md");

/** { system, preamble } from runner/agent-system.md. Throws when a section is missing. */
export function loadAgentText(text = readFileSync(AGENT_SYSTEM_FILE, "utf8")) {
  const system = sectionText(text, "System prompt");
  const preamble = sectionText(text, "Run preamble");
  if (!system) throw new Error("runner/agent-system.md has no '## System prompt' section");
  if (!preamble) throw new Error("runner/agent-system.md has no '## Run preamble' section");
  return { system, preamble };
}

/** Environment: cloud, limited networking, package registries only, no MCP, no allowed hosts. */
export function environmentRequest({ name }) {
  return {
    name,
    config: {
      type: "cloud",
      networking: { type: "limited", allow_package_managers: true, allow_mcp_servers: false },
    },
  };
}

/** Agent: the built-in toolset with web search and web fetch off; no MCP, no skills, no custom tools. */
export function agentRequest({ name, system, metadata = {} }) {
  return {
    name,
    model: MODEL,
    system,
    metadata,
    tools: [
      {
        type: "agent_toolset_20260401",
        default_config: { enabled: true, permission_policy: { type: "auto" } },
        configs: [
          { name: "web_search", enabled: false },
          { name: "web_fetch", enabled: false },
        ],
      },
    ],
  };
}

/** Session budget in minor units (cents) as an integer string, as the API requires. */
export function budgetLimit(capCents) {
  if (!Number.isSafeInteger(capCents) || capCents <= 0) throw new Error(`budgetLimit: ${capCents} is not a positive whole number of cents`);
  return { type: "limit", max_list_cost: { amount: String(capCents), currency: "USD" } };
}

/** Session: the agent, the environment, the tarball as a file resource, the budget. No vaults, no repositories. */
export function sessionRequest({ agentId, agentVersion, environmentId, fileId, capCents, title, metadata = {} }) {
  return {
    agent: agentVersion === undefined ? { type: "agent", id: agentId } : { type: "agent", id: agentId, version: agentVersion },
    environment_id: environmentId,
    title,
    metadata,
    resources: [{ type: "file", file_id: fileId, mount_path: TARBALL_MOUNT }],
    budget: budgetLimit(capCents),
  };
}

/** The only user message: the fixed preamble, then the approved prompt verbatim. */
export function initialMessageText({ preamble, prompt }) {
  return `${preamble}\n\n${prompt}`;
}

/** Answers a tool call paused for approval: nobody approves calls during a run. */
export function denyEvent(toolUseId) {
  return { type: "user.tool_confirmation", tool_use_id: toolUseId, result: "deny", deny_message: "Nobody approves tool calls during a commons run. Continue without this call." };
}

export function userMessageEvent(text) {
  return { type: "user.message", content: [{ type: "text", text }] };
}

/** Stop reasons after which the session is done for this run. */
export const FINAL_STOP_REASONS = ["end_turn", "budget_reached", "retries_exhausted", "refusal"];

/** usage.list_cost {amount:"123", currency:"USD"} -> integer cents; null when absent. */
export function listCostCents(usage) {
  const lc = usage?.list_cost;
  if (!lc || typeof lc.amount !== "string" || !/^\d+$/.test(lc.amount)) return null;
  if (lc.currency && lc.currency !== "USD") throw new Error(`list_cost currency ${lc.currency} is not USD`);
  return Number(lc.amount);
}

/**
 * Adapter over an Anthropic client. Every method is a thin call; the run flow
 * in run.mjs decides what to call and when.
 */
export function createManagedAgents(client, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} } = {}) {
  const beta = client.beta;
  return {
    async uploadTarball(buffer, filename = "repo.tar.gz") {
      const { toFile } = await import("@anthropic-ai/sdk");
      const file = await beta.files.upload({ file: await toFile(buffer, filename, { type: "application/gzip" }) });
      return file.id;
    },
    async createEnvironment(params) {
      return beta.environments.create(params);
    },
    async createAgent(params) {
      return beta.agents.create(params);
    },
    async createSession(params) {
      return beta.sessions.create(params);
    },
    async retrieveSession(sessionId) {
      return beta.sessions.retrieve(sessionId);
    },

    /**
     * Opens the event stream, sends the user message, and reads events until the
     * session is idle with a final stop reason, or terminated. A tool call that
     * pauses for approval is denied: nobody watches a run.
     *
     * The event stream has no replay, and a two-hour stream can drop. When it
     * errors with a transient error (a network error, 408, 409, 429 or 5xx) or
     * ends while the session is still working, the runner reopens it, reads the
     * session's event history for the gap (deduplicated by event id), checks the
     * session's status, answers any paused call, and carries on, until the
     * session settles or `timeoutMs` has passed since the start. Any other error
     * is thrown. Every stream it opens is aborted before it returns.
     * Returns { stopReason, errors:[...], terminated, timedOut, reconnects }.
     */
    async runToIdle(sessionId, text, { timeoutMs = 2 * 60 * 60 * 1000, onEvent = () => {}, pollMs = 10_000, maxReconnects = null, now = () => Date.now() } = {}) {
      const result = { stopReason: null, errors: [], terminated: false, timedOut: false, reconnects: 0 };
      const deadline = now() + timeoutMs;
      const reconnectLimit = maxReconnects ?? Math.ceil(timeoutMs / Math.max(1, pollMs)) + 10;
      const seen = new Set();
      const denied = new Set();
      let lastProcessedAt = null;

      const deny = async (id) => {
        if (!id || denied.has(id)) return;
        denied.add(id);
        try {
          await beta.sessions.events.send(sessionId, { events: [denyEvent(id)] });
        } catch (error) {
          // A transient failure is retried when the call shows up again; any
          // other (the call was already answered) is only logged.
          if (isTransient(error)) denied.delete(id);
          log(`could not deny the paused call ${id}: ${error.message}`);
        }
      };
      /** Handles one event; returns "idle" or "terminated" when the run is over, else null. */
      const handle = async (event) => {
        if (event?.id) {
          if (seen.has(event.id)) return null;
          seen.add(event.id);
        }
        if (event?.processed_at) lastProcessedAt = event.processed_at;
        onEvent(event);
        if (event.type === "session.error") result.errors.push(event.error?.type ?? "error");
        if ((event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use") && event.evaluated_permission === "ask") await deny(event.id);
        if (event.type === "session.status_idle") {
          const reason = event.stop_reason?.type;
          if (reason === "requires_action") for (const id of event.stop_reason.event_ids ?? []) await deny(id);
          else if (reason) {
            result.stopReason = reason;
            return "idle";
          }
        }
        if (event.type === "session.status_terminated") {
          result.terminated = true;
          return "terminated";
        }
        return null;
      };
      /** After a reconnect: the events missed in the gap, then the session's status. */
      const catchUp = async () => {
        const params = lastProcessedAt ? { order: "asc", "created_at[gte]": lastProcessedAt } : { order: "asc" };
        for await (const event of listEvents(beta.sessions.events.list(sessionId, params))) {
          const done = await handle(event);
          if (done) return done;
        }
        const session = await beta.sessions.retrieve(sessionId);
        if (session.status === "terminated") {
          result.terminated = true;
          return "terminated";
        }
        if (session.status === "idle") {
          const page = await beta.sessions.events.list(sessionId, { order: "desc", types: ["session.status_idle"], limit: 1 });
          const last = page.data?.[0];
          const reason = last?.stop_reason?.type ?? null;
          if (reason === "requires_action") for (const id of last.stop_reason.event_ids ?? []) await deny(id);
          else if (reason) {
            result.stopReason = reason;
            return "idle";
          }
        }
        return null;
      };
      const interrupt = async () => {
        result.timedOut = true;
        try {
          await beta.sessions.events.send(sessionId, { events: [{ type: "user.interrupt" }] });
        } catch (error) {
          result.errors.push(`interrupt failed: ${error.message}`);
        }
        return result;
      };

      let first = true;
      for (;;) {
        if (now() >= deadline) return interrupt();
        let stream = null;
        try {
          try {
            stream = await beta.sessions.events.stream(sessionId);
          } catch (error) {
            if (first || !isTransient(error)) throw error;
            log(`could not reopen the event stream: ${error.message}`);
            stream = null;
          }
          if (first) {
            first = false;
            await beta.sessions.events.send(sessionId, { events: [userMessageEvent(text)] });
          } else {
            let done = null;
            try {
              done = await catchUp();
            } catch (error) {
              if (!isTransient(error)) throw error;
              log(`could not read the session after a dropped stream: ${error.message}`);
            }
            if (done) return result;
          }
          if (stream) {
            let timer = null;
            const timeout = new Promise((resolve) => {
              timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - now()));
              timer.unref?.();
            });
            const consume = (async () => {
              for await (const event of stream) {
                const done = await handle(event);
                if (done) return done;
              }
              return "stream_ended";
            })();
            let outcome;
            try {
              outcome = await Promise.race([consume, timeout]);
            } catch (error) {
              if (!isTransient(error)) throw error;
              log(`the event stream dropped: ${error.message}; reconnecting`);
              outcome = "stream_error";
            } finally {
              clearTimeout(timer);
            }
            if (outcome === "timeout") {
              consume.catch(() => {});
              return interrupt();
            }
            if (outcome === "idle" || outcome === "terminated") return result;
          }
        } finally {
          stream?.controller?.abort?.();
        }
        // The stream ended or dropped while the session may still be working.
        result.reconnects += 1;
        if (result.reconnects > reconnectLimit) {
          result.errors.push("the event stream kept closing and the session did not settle");
          return result;
        }
        await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
      }
    },

    /**
     * Stops a session that may still be working and waits until it is idle or
     * terminated, so its cost stops growing before the runner reads it. Sends
     * `user.interrupt`, then polls. Returns { settled, status }.
     */
    async settle(sessionId, { attempts = 30, pollMs = 10_000 } = {}) {
      let status = null;
      try {
        status = (await beta.sessions.retrieve(sessionId)).status ?? null;
      } catch (error) {
        log(`could not read session ${sessionId}: ${error.message}`);
      }
      if (status === "idle" || status === "terminated") return { settled: true, status };
      try {
        await beta.sessions.events.send(sessionId, { events: [{ type: "user.interrupt" }] });
      } catch (error) {
        log(`could not interrupt session ${sessionId}: ${error.message}`);
      }
      for (let i = 0; i < attempts; i += 1) {
        try {
          status = (await beta.sessions.retrieve(sessionId)).status ?? null;
        } catch (error) {
          log(`could not read session ${sessionId}: ${error.message}`);
        }
        if (status === "idle" || status === "terminated") return { settled: true, status };
        await sleep(pollMs);
      }
      return { settled: false, status };
    },

    /** Integer cents of list cost so far; null when the session reports none. */
    async sessionCostCents(sessionId) {
      const session = await beta.sessions.retrieve(sessionId);
      return listCostCents(session.usage);
    },

    /** Output files of the session (retries for the short indexing lag after idle). */
    async listOutputs(sessionId, { attempts = 3, delayMs = 2000 } = {}) {
      for (let i = 0; i < attempts; i += 1) {
        const files = [];
        for await (const f of beta.files.list({ scope_id: sessionId, betas: [MANAGED_AGENTS_BETA] })) files.push(f);
        if (files.length || i === attempts - 1) return files;
        log(`no output files yet; retrying in ${delayMs} ms`);
        await sleep(delayMs);
      }
      return [];
    },
    async downloadText(fileId) {
      const response = await beta.files.download(fileId, { betas: [MANAGED_AGENTS_BETA] });
      return response.text();
    },
    async archiveSession(id) {
      return beta.sessions.archive(id);
    },
    async archiveAgent(id) {
      return beta.agents.archive(id);
    },
    async archiveEnvironment(id) {
      return beta.environments.archive(id);
    },
    async deleteFile(id) {
      return beta.files.delete(id);
    },
  };
}

/** Where every request with a commons key goes. */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

/**
 * Builds a real client for a key. The key goes only into the client object, and
 * the client only talks to api.anthropic.com: the base URL is set here, so an
 * ANTHROPIC_BASE_URL in the operator's environment cannot send the key to
 * another host, and ANTHROPIC_AUTH_TOKEN is not read. The SDK merges
 * ANTHROPIC_CUSTOM_HEADERS into every request and offers no way to drop them,
 * so the runner refuses to build a client while that variable is set.
 */
export async function createAnthropicClient(apiKey, { logger, env = process.env } = {}) {
  if (env.ANTHROPIC_CUSTOM_HEADERS !== undefined && env.ANTHROPIC_CUSTOM_HEADERS !== "") {
    throw new Error("ANTHROPIC_CUSTOM_HEADERS is set; the runner sends no extra headers with a commons key. Unset it and run again.");
  }
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  return new Anthropic({ apiKey, authToken: null, baseURL: ANTHROPIC_BASE_URL, logLevel: "warn", ...(logger ? { logger } : {}) });
}

/** Whether an API or network error is worth reconnecting after. */
export function isTransient(error) {
  const status = error?.status;
  if (status === undefined || status === null) return true; // a network error: no HTTP response
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/** Iterates a list call: an SDK PagePromise (async iterable over every page) or a plain { data } page. */
async function* listEvents(listed) {
  if (listed && typeof listed[Symbol.asyncIterator] === "function") {
    yield* listed;
    return;
  }
  const page = await listed;
  yield* page?.data ?? [];
}
