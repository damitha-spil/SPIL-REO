// The local chat server. Treat it like a local admin tool: 127.0.0.1 only, a per-launch token,
// Host and Origin checks, capped bodies, an allowlist for static files, no CORS.

import { findProvider } from "../brain/providers.ts";
import { isModelBackend } from "../brain/models.ts";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "../brand.ts";
import { handleBrainRoute } from "./brain.ts";
import type { BrainRouteOptions } from "./brain.ts";
import { HttpError, MAX_BODY_BYTES, readJson, sendJson } from "./http.ts";
import { projectSummary, suggestions } from "./project.ts";
import { ChatStore } from "../chat/store.ts";
import { AttachmentStore, canOpen, isAttachmentId, MAX_FILES_PER_MESSAGE } from "../chat/attachments.ts";
import { ApprovalHub } from "../chat/approvals.ts";
import type { ApprovalCard } from "../chat/approvals.ts";
import { CreationLog } from "../chat/follow-through.ts";
import { addMemory as addUserMemory, listMemory as listUserMemory, MAX_MEMORIES, MAX_MEMORY_CHARS, memoryBlock, parseRemember, removeMemory as removeUserMemory, updateMemory as updateUserMemory, isMemoryId } from "../chat/memory.ts";
import { MAX_MISSIONS_RUNNING, MISSION_LOOP_MS, MissionManager } from "../chat/missions.ts";
import { listTodos, setTodos } from "../chat/todos.ts";
import { repeatedRequests } from "../chat/repeats.ts";
import { maskOutgoing as maskOutgoingForConfirm } from "../mask/mask.ts";
import { DEFAULT_OUTPUT_CAP, DEFAULT_TIME_LIMIT_MIN, MAX_CONCURRENT_SCHEDULE_RUNS, MAX_OUTPUT_CAP, MAX_TIME_LIMIT_MIN, Scheduler } from "../schedule/scheduler.ts";
import { SCHEDULE_TASKS, nextRun, parseSchedule } from "../schedule/parse.ts";
import { pickToolSet } from "../chat/agent-loop.ts";
import type { MissionView } from "../chat/missions.ts";
import { fileOpenCommand } from "./attachment-routes.ts";
import { createAttachmentRoutes } from "./attachment-routes.ts";
import type { AttachmentsInput } from "../chat/prompt.ts";
import { openDb } from "../index/db.ts";
import { dbPath } from "../config.ts";
import type { Db } from "../index/db.ts";
import { getDoc, search } from "../index/search.ts";
import { appVersion, buildOverview } from "./overview.ts";
import { loadVault } from "../vault/load.ts";
import { indexVault } from "../index/notes.ts";
import { revertNoteStatus, setNoteStatus } from "../rules/manage.ts";
import type { StatusSnapshot } from "../rules/manage.ts";
import { buildInbox, inboxNote, isNoteId } from "./inbox.ts";
import { LiveSessionController } from "../qa/dsl.ts";
import { runHealth } from "../health/health.ts";
import { pickedSkillPrompt } from "../roles/skills.ts";
import { generatedSkillsDir } from "../agents/creations.ts";
import { Confirmations } from "../safety/confirm.ts";
import { proposeStepList } from "../steps/store.ts";
import { describeBackends } from "../brain/select.ts";
import { effectiveBrain } from "../brain/settings.ts";
import type { CompleteFn } from "../brain/client.ts";
import type { GuardConfig } from "../types.ts";
import { answer, MAX_QUESTION_CHARS, UNTRUSTED_MARK } from "../chat/answer.ts";
import { identityReply, isGreetingOrIdentity } from "../chat/identity.ts";
import { NOTES_NEED_INDEX, openAnswer } from "../chat/open-answer.ts";
import { createProviderRoutes } from "./providers.ts";
import { runAgent } from "../chat/agent-loop.ts";
import { createPullLister } from "../prs/pulls.ts";
import { createPrRoutes } from "../prs/pr-routes.ts";
import { browserCommand, createRepoRoutes, defaultLaunch } from "../repos/routes.ts";
import type { RepoRouteDeps } from "../repos/routes.ts";
import { handleCodeReviewRoute } from "./code-review-routes.ts";
import { handleCodeQualityRoute } from "./code-quality-routes.ts";
import { handleRsiRoute } from "./rsi-routes.ts";
import { handleQaLabRoute } from "./qa-lab-routes.ts";
import { handleQaRoute } from "./qa-routes.ts";
import { handlePluginsRoute } from "./plugins-routes.ts";
import { handleReoRoute } from "./reo-routes.ts";
import { handleToolsRoute } from "./tools-routes.ts";
import { planChat } from "../chat/actions/plan.ts";
import type { Plan } from "../chat/actions/plan.ts";
import { describeGate, runAction } from "../chat/actions/run.ts";
import type { ActionContext } from "../chat/actions/run.ts";
import type { ChatCard } from "../chat/actions/chat-card.ts";
import { prepareToolCall, runToolCall } from "../chat/actions/tool-host.ts";
import { loadToolSettings } from "../chat/actions/tool-settings.ts";
import type { ToolDeps } from "../chat/actions/tool-types.ts";
import { makeToolCtx } from "../chat/actions/workspace.ts";
import { isLabRunning } from "../qa/lab/lab-run.ts";
import { createPrInsight } from "../prs/insight.ts";
import { pullDiff } from "../prs/pr-diff.ts";
import { handleLivePagesRoute } from "./live-pages-routes.ts";
import { renderLivePageDocument } from "../live-pages/store.ts";
import type { ReviewProviderDeps } from "../review/providers-hub.ts";
import { loadPrices } from "../usage/prices.ts";
import { readUsage } from "../usage/record.ts";
import { RANGES, usageReport } from "../usage/report.ts";
import type { Range } from "../usage/report.ts";
import { limitsReport } from "../usage/limits.ts";
import type { LimitsOptions } from "../usage/limits.ts";
import { parseToolLine, runToolLine } from "../tools/native/chat.ts";
import type { NativeDeps } from "../tools/native/chat.ts";
import type { AnswerDeps, AnswerResult, ChatTurn, Step } from "../chat/answer.ts";
import { recordFeedback } from "../chat/feedback.ts";
import { isChatId, maskForStorage, WITHHELD } from "../chat/store.ts";
import { addPrompt, listPrompts, removePrompt } from "../chat/prompts.ts";
import { decideRoute, lastQaResult, routeQa } from "../chat/qa-route.ts";
import { checkTools, runSetup, SetupRefused, validateSetupNames } from "../health/tools.ts";
import type { HealthToolsDeps } from "../health/tools.ts";
import { FullQaBusy, runFullAppQa } from "../qa/full-qa.ts";
import type { FullQaDeps } from "../qa/full-qa.ts";
import { compactFullQa, fullQaSummary } from "../qa/full-qa-store.ts";
import type { RouteMode } from "../chat/qa-route.ts";
import { COMMANDS, HeavyLock, loadCommandTable, parseSlash, runMainProcess } from "../chat/commands.ts";
import type { RunProcess } from "../chat/commands.ts";

export { MAX_BODY_BYTES };
/** Streamed command output stops after this many characters (the final result is still complete). */
export const MAX_STREAM_CHARS = 64 * 1024;
const NDJSON = "application/x-ndjson";
export const COOKIE_NAME = "guard_token";
/** The slash-menu data and the backend probe are cached this long (probing runs `claude`). */
const BACKEND_CACHE_MS = 30_000;

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
/** The built web app is the only UI. Files are looked up on each request, so a build made after start is picked up. */
export const DEFAULT_UI_DIR = join(ROOT_DIR, "web", "dist");
/** Source copies of the pair page's assets, used while the app is not built. */
const PUBLIC_SOURCE_DIR = join(ROOT_DIR, "web", "public");

/** The only files that are served by URL, besides the build's /assets/ folder. */
export const STATIC_FILES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
  "/favicon-16.png": { file: "favicon-16.png", type: "image/png" },
  "/favicon-32.png": { file: "favicon-32.png", type: "image/png" },
  "/favicon-48.png": { file: "favicon-48.png", type: "image/png" },
  "/favicon-256.png": { file: "favicon-256.png", type: "image/png" },
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", type: "image/png" },
  "/favicon.ico": { file: "favicon.ico", type: "image/x-icon" },
  "/logo.png": { file: "logo.png", type: "image/png" },
  "/themes.css": { file: "themes.css", type: "text/css; charset=utf-8" },
  "/theme-init.js": { file: "theme-init.js", type: "text/javascript; charset=utf-8" },
  "/pair.css": { file: "pair.css", type: "text/css; charset=utf-8" },
};

export const CSP = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";

/** Files the "Open Guard" page may load before a browser is paired: colours and the icon only. */
const PUBLIC_FILES = new Set(["/themes.css", "/pair.css", "/favicon.svg", "/favicon-32.png", "/logo.png"]);

const PAIR_PAGE = `<!doctype html><html lang="en" data-style="noir" data-mode="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SPIL REO</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/themes.css"><link rel="stylesheet" href="/pair.css"></head><body><main class="pair"><img class="pair-logo" src="/favicon.svg" alt="" width="64" height="64"><h1>SPIL REO</h1><p>A Multi-Agent Quality Engineering &amp; Software Assurance Platform. Powered by SPIL Labs. Press the button to open SPIL REO here.</p><a class="pair-btn" href="/pair">Open SPIL REO</a><p class="pair-small">If the button does not work, start SPIL REO again with <code>npm run desktop</code> or <code>npm run ui</code>.</p></main></body></html>`;

/** Shown while web/dist is missing, for example during a build. It reloads by itself; no script (CSP). */
const BUILDING_PAGE = `<!doctype html><html lang="en" data-style="noir" data-mode="light"><head><meta charset="utf-8"><meta http-equiv="refresh" content="3"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SPIL REO</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="stylesheet" href="/themes.css"><link rel="stylesheet" href="/pair.css"></head><body><main class="pair"><h1>SPIL REO</h1><p>The app is being built. This page reloads by itself.</p><p class="pair-small">If it stays here, run <code>npm run web:build</code>.</p></main></body></html>`;

export interface BackendInfo { wanted: string; picked: string | null; label: string; model?: string }

export interface ServerDeps {
  token: string;
  /** Tool health and setup: tests inject a fake process runner. */
  healthTools?: HealthToolsDeps;
  /** Full QA layers: tests inject a fake app connection and fake tools. */
  fullQa?: FullQaDeps;
  /** QA Lab: tests inject a fake process, app connection and learner. */
  qaLab?: import("../qa/lab/lab-run.ts").LabDeps;
  complete: CompleteFn;
  /** Opens the index; null when it does not exist. release() is called when the request is done. */
  openIndex?: () => { db: Db; release: () => void } | null;
  uiDir?: string;
  runProcess?: RunProcess;
  commandTable?: () => Promise<Set<string>>;
  backendInfo?: () => Promise<BackendInfo>;
  /** Model and API key settings: tests inject a fake environment, secret store and model call. */
  brain?: BrainRouteOptions;
  /** Network, browser and process access of the native tools: tests inject fakes. */
  native?: NativeDeps;
  /** Access used by the limits report: tests inject fakes. */
  limits?: LimitsOptions;
  /** Access used by the repo and pull request routes: tests inject fakes. */
  repos?: RepoRouteDeps;
  /** Access used by the code review provider hub: tests inject fakes. */
  codeReviewProviders?: ReviewProviderDeps;
  /** Opens a stored attachment with the OS default app: tests inject a fake. */
  openFile?: (command: string, args: string[]) => Promise<void>;
  /** Chat tools (commands, git state, web): tests inject fakes. */
  chatTools?: ToolDeps;
}

export function backendLabel(id: string | null): string {
  if (id === "antigravity-cli") return "Antigravity plan";
  if (id === "claude-cli") return "Claude plan";
  if (id === "anthropic-api") return "API key";
  if (id === "opencode-cli") return "OpenCode";
  const provider = findProvider(id ?? "");
  if (provider) return provider.label;
  return "No model";
}

async function defaultBackendInfo(cfg: GuardConfig): Promise<BackendInfo> {
  const eff = effectiveBrain(cfg);
  const d = await describeBackends(cfg);
  const model = isModelBackend(d.picked) ? eff.models[d.picked].id : undefined;
  const base = backendLabel(d.picked);
  return { wanted: d.wanted, picked: d.picked, label: model ? `${base} (${model})` : base, ...(model ? { model } : {}) };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export function newToken(): string {
  return randomBytes(24).toString("hex");
}

export function createGuardServer(cfg: GuardConfig, deps: ServerDeps): Server {
  const uiDir = deps.uiDir ?? DEFAULT_UI_DIR;
  const store = new ChatStore(cfg.dataDir);
  const attachments = new AttachmentStore(cfg.dataDir);
  const attachmentRoutes = createAttachmentRoutes({ chats: store, files: attachments, launch: deps.openFile ?? defaultLaunch });
  // Approval cards (generic Approve/Decline) and background missions live in memory for this engine run.
  const approvals = new ApprovalHub();
  const missions = new MissionManager();
  const withApprovals = (m: MissionView): MissionView & { approvals: ApprovalCard[] } => ({ ...m, approvals: m.status === "running" ? approvals.list(m.chatId).filter((c) => c.state === "pending") : [] });
  // One lazily opened index handle for the one project.
  let cached: { file: string; db: Db } | null = null;
  const openIndex = (): { db: Db; release: () => void } | null => {
    if (deps.openIndex) return deps.openIndex();
    const file = dbPath(cfg);
    if (!existsSync(file)) return null;
    if (!cached || cached.file !== file) {
      cached?.db.close();
      cached = { file, db: openDb(file) };
    }
    return { db: cached.db, release: () => {} };
  };
  const repoRoutes = createRepoRoutes(deps.repos);
  const prRoutes = createPrRoutes(deps.repos?.pulls, cfg.root);
  const listPullsForAgent = createPullLister(deps.repos?.pulls);
  const prInsight = createPrInsight(deps.repos?.pulls, cfg.root);
  const providerRoutes = createProviderRoutes();
  const lock = new HeavyLock();
  const confirmations = new Confirmations();
  /**
   * True when the owner has just confirmed exactly this action. Otherwise it answers 409 with a one-time token and
   * what would be sent where, and the caller must stop. Text that looks like a secret is never offered at all.
   */
  const confirmGate = (res: ServerResponse, body: Record<string, unknown>, a: { action: string; what: string; where: string; sends: unknown }): boolean => {
    const { confirmToken, ...rest } = body;
    const bound = { body: rest, where: a.where, sends: a.sends };
    if (confirmations.consume(confirmToken, a.action, bound)) return true;
    const shown = maskOutgoingForConfirm(JSON.stringify(a.sends, null, 2) ?? "");
    if (!shown.ok) throw new HttpError(400, `Not sent: it looks like it holds a secret (${shown.blocked.map((b) => b.kind).join(", ")}).`);
    sendJson(res, 409, {
      error: "Confirm this action first.",
      confirm: { token: confirmations.issue(a.action, bound), what: a.what, where: maskForStorage(a.where), sends: shown.text.slice(0, 4000) },
    });
    return false;
  };
  // Schedules run only while this server runs.
  const scheduler = new Scheduler({ dataDir: cfg.dataDir, cwd: cfg.root, lock });
  const liveQa = new LiveSessionController();
  const runProcess = deps.runProcess ?? runMainProcess;
  const commandTable = deps.commandTable ?? loadCommandTable;
  const backendInfo = deps.backendInfo ?? (() => defaultBackendInfo(cfg));
  let backendCache: { at: number; value: BackendInfo } | null = null;
  const withIndex = async <T>(fn: (db: Db) => Promise<T> | T): Promise<T | null> => {
    const h = openIndex();
    if (!h) return null;
    try {
      return await fn(h.db);
    } finally {
      h.release();
    }
  };

  // What this server session changed, so Undo can put a note back. Memory only; text of notes stays here.
  const changed = new Map<string, StatusSnapshot>(); // key: note id
  const MAX_UNDO = 100;
  const reindex = async (): Promise<void> => {
    await withIndex((db) => indexVault(db, cfg.vaultDir));
  };

  const json = sendJson;

  const wantsNdjson = (req: IncomingMessage): boolean => (req.headers.accept ?? "").includes(NDJSON);
  /** Starts a newline-delimited JSON reply; each event is flushed as it is written. */
  const startStream = (res: ServerResponse): ((ev: unknown) => void) => {
    res.writeHead(200, { "Content-Type": NDJSON + "; charset=utf-8", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    return (ev) => {
      if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + "\n");
    };
  };

  async function cachedBackend(): Promise<BackendInfo> {
    if (backendCache && Date.now() - backendCache.at < BACKEND_CACHE_MS) return backendCache.value;
    const value = await backendInfo();
    backendCache = { at: Date.now(), value };
    return value;
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<void> {
    // Model and key settings are machine-wide. A stray `dept` parameter from an older page is ignored.
    if (await handleBrainRoute({ req, res, path, method, cfg, ...(deps.brain ? { options: deps.brain } : {}) })) {
      if (method !== "GET") {
        backendCache = null;
        providerRoutes.forget();
      }
      return;
    }
    if (await providerRoutes.handle({ req, res, path, method, cfg, options: deps.brain ?? {} })) {
      if (method !== "GET") backendCache = null;
      return;
    }
    const dcfg = cfg;
    if (await repoRoutes({ req, res, path, method, cfg, complete: deps.complete, openIndex })) return;
    if (
      await prRoutes({
        req,
        res,
        path,
        method,
        cfg,
        complete: deps.complete,
        backendInfo: cachedBackend,
        confirmGate: (body, a) => confirmGate(res, body, a),
      })
    ) {
      return;
    }
    if (await handleCodeQualityRoute({ req, res, path, method, cfg, lock, confirmGate })) return;
    if (
      await handleCodeReviewRoute({
        req,
        res,
        path,
        method,
        cfg,
        complete: deps.complete,
        openIndex,
        confirmGate,
        ...(deps.codeReviewProviders ? { providers: deps.codeReviewProviders } : {}),
      })
    ) {
      return;
    }
    if (await handleRsiRoute({ req, res, path, method, cfg })) return;
    if (await handleQaLabRoute({ req, res, path, method, cfg, lock, confirmGate, deps: deps.qaLab })) return;
    if (await handleToolsRoute({ req, res, path, method, cfg })) return;
    if (await handleLivePagesRoute({ req, res, path, method, cfg })) return;
    if (await handleReoRoute({ req, res, path, method, cfg, confirmGate })) return;
    if (await handlePluginsRoute({ req, res, path, method, cfg, confirmGate })) return;
    if (await handleQaRoute({
      req,
      res,
      path,
      method,
      cfg,
      lock,
      liveQa,
      complete: deps.complete,
      ...(deps.fullQa ? { fullQa: deps.fullQa } : {}),
      openIndex,
      reindex,
      confirmGate,
    })) return;
    // Cheap liveness answer for the app's connection check: no index, files or model.
    if (path === "/api/ping" && method === "GET") return json(res, 200, { ok: true });
    if (path === "/api/health/tools" && method === "GET") {
      const recheck = new URL(req.url ?? "/", "http://x").searchParams.get("recheck") === "1";
      return json(res, 200, await checkTools(dcfg, deps.healthTools ?? {}, recheck));
    }
    // Setup runs only from the owner's click in the app. Names must be in the catalog; the script runs with an argument list.
    if (path === "/api/health/setup" && method === "POST") {
      const body = await readJson(req);
      let names: string[];
      try { names = validateSetupNames(body["tools"], deps.healthTools?.scriptsDir); } catch (e) { throw new HttpError(400, e instanceof SetupRefused ? e.message : "Bad request."); }
      const live = startStream(res);
      const ac = new AbortController();
      res.on("close", () => { if (!res.writableEnded) ac.abort(); });
      try {
        await runSetup(dcfg, names, live, ac.signal, deps.healthTools ?? {});
      } catch (e) {
        live({ type: "error", message: e instanceof SetupRefused ? e.message : "The setup could not finish." });
      }
      return void res.end();
    }
    if (path === "/api/health" && method === "GET") return json(res, 200, await runHealth(dcfg, deps.brain ? { brain: deps.brain } : {}));
    if (path === "/api/usage" && method === "GET") {
      const range = new URL(req.url ?? "/", "http://x").searchParams.get("range") ?? "7d";
      if (!(RANGES as readonly string[]).includes(range)) throw new HttpError(400, `Use range: ${RANGES.join(", ")}.`);
      return json(res, 200, usageReport(readUsage(dcfg.dataDir), range as Range, loadPrices(dcfg.root)));
    }
    if (path === "/api/usage/limits" && method === "GET") {
      const refresh = new URL(req.url ?? "/", "http://x").searchParams.get("refresh") === "1";
      return json(res, 200, await limitsReport(dcfg, { ...(deps.limits ?? { probeClis: true }), ...(refresh ? { refresh: true } : {}) }));
    }
    if (path === "/api/status" && method === "GET") {
      const index = await withIndex((db) => {
        const rows = db.prepare("SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind").all() as { kind: string; n: number }[];
        const counts: Record<string, number> = {};
        for (const r of rows) counts[r.kind] = r.n;
        return counts;
      });
      const { notes, problems } = loadVault(dcfg.vaultDir);
      return json(res, 200, {
        index: index ?? null,
        vault: { notes: notes.length, problems: problems.length },
        backend: await cachedBackend().catch(() => ({ wanted: "auto", picked: null, label: "No model" })),
        running: lock.running,
        productName: PRODUCT_NAME,
        version: appVersion(),
      });
    }

    if (path === "/api/project" && method === "GET") {
      const h = openIndex();
      try {
        return json(res, 200, projectSummary(dcfg, h?.db ?? null));
      } finally {
        h?.release();
      }
    }

    if (path === "/api/overview" && method === "GET") {
      const h = openIndex();
      try {
        return json(res, 200, buildOverview(dcfg, h?.db ?? null));
      } finally {
        h?.release();
      }
    }

    // Quick search over notes, commits and files for the top bar. Read-only, internal_dev audience.
    if (path === "/api/search" && method === "GET") {
      const q = (new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "").slice(0, 200);
      const hits = await withIndex((db) => search(db, q, { audience: "internal_dev", limit: 8 }));
      return json(res, 200, { hits: (hits ?? []).map((x) => ({ kind: x.kind, ref: x.ref, title: x.title, status: x.status ?? null })) });
    }

    if (path === "/api/suggestions" && method === "GET") return json(res, 200, { suggestions: suggestions(dcfg) });

    if (path === "/api/commands" && method === "GET") {
      const table = await commandTable();
      return json(res, 200, {
        commands: COMMANDS.map((c) => ({ name: c.name, usage: c.usage, help: c.help, heavy: c.heavy, available: !c.requires || table.has(c.requires) })),
        running: lock.running,
      });
    }

    if (path === "/api/doc" && method === "GET") {
      const ref = new URL(req.url ?? "/", "http://x").searchParams.get("ref") ?? "";
      if (!ref || ref.length > 500) throw new HttpError(400, "Missing ref.");
      const doc = await withIndex((db) => getDoc(db, ref, "internal_dev"));
      if (!doc) throw new HttpError(404, "Not found.");
      return json(res, 200, doc);
    }

    if (await attachmentRoutes(req, res, path, method)) return;
    if (path === "/api/chats" && method === "GET") return json(res, 200, { chats: store.list() });
    if (path === "/api/chats" && method === "POST") return json(res, 201, store.create());
    if (path === "/api/chats/search" && method === "GET") {
      return json(res, 200, { hits: store.search(new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "") });
    }

    // Saved prompts for the chat box. Text with a detected secret is refused, never stored.
    // Schedules: plain words are checked first (preview), then saved. Read-only commands only, no model.
    if (path === "/api/schedules" && method === "GET") {
      return json(res, 200, {
        schedules: scheduler.list(), tasks: SCHEDULE_TASKS.map((t) => t.names[0]),
        limits: { timeLimitMin: DEFAULT_TIME_LIMIT_MIN, maxTimeLimitMin: MAX_TIME_LIMIT_MIN, outputCap: DEFAULT_OUTPUT_CAP, maxOutputCap: MAX_OUTPUT_CAP, concurrent: MAX_CONCURRENT_SCHEDULE_RUNS },
      });
    }
    if ((path === "/api/schedules" || path === "/api/schedules/preview") && method === "POST") {
      const body = await readJson(req);
      const phrase = typeof body["phrase"] === "string" ? body["phrase"].slice(0, 200) : "";
      if (path === "/api/schedules/preview") {
        const p = parseSchedule(phrase);
        if (!p.ok) throw new HttpError(400, p.error);
        return json(res, 200, { summary: p.summary, nextRun: nextRun(p.when, new Date()).toISOString() });
      }
      const r = scheduler.add(phrase, { timeLimitMin: body["timeLimitMin"], outputCap: body["outputCap"] });
      if (!r.ok) throw new HttpError(400, r.error);
      return json(res, 201, { schedule: r.schedule });
    }
    const scheduleMatch = /^\/api\/schedules\/([a-f0-9]{16})$/.exec(path);
    if (scheduleMatch && method === "PATCH") {
      const body = await readJson(req);
      if (typeof body["paused"] !== "boolean") throw new HttpError(400, "Send paused: true or false.");
      const s = scheduler.setPaused(scheduleMatch[1] as string, body["paused"]);
      if (!s) throw new HttpError(404, "No such schedule.");
      return json(res, 200, { schedule: s });
    }
    if (scheduleMatch && method === "DELETE") {
      if (!scheduler.remove(scheduleMatch[1] as string)) throw new HttpError(404, "No such schedule.");
      return json(res, 200, { deleted: true });
    }

    // Requests the owner keeps repeating, counted here with no model. A suggestion only: nothing is saved by this.
    if (path === "/api/suggestions/repeats" && method === "GET") return json(res, 200, { repeats: repeatedRequests(store, listPrompts(dcfg.dataDir).map((p) => p.text)) });
    if (path === "/api/prompts" && method === "GET") return json(res, 200, { prompts: listPrompts(dcfg.dataDir) });
    if (path === "/api/prompts" && method === "POST") {
      const body = await readJson(req);
      const r = addPrompt(dcfg.dataDir, typeof body["name"] === "string" ? body["name"] : "", typeof body["text"] === "string" ? body["text"] : "");
      if (!r.ok) throw new HttpError(400, r.error);
      return json(res, 201, { prompt: r.prompt });
    }
    const promptMatch = /^\/api\/prompts\/([a-f0-9]{16})$/.exec(path);
    if (promptMatch && method === "DELETE") {
      if (!removePrompt(dcfg.dataDir, promptMatch[1] as string)) throw new HttpError(404, "No such prompt.");
      return json(res, 200, { deleted: true });
    }

    // Memory: facts the owner asked REO to remember. Per machine, capped, anything the masker flags is refused.
    if (path === "/api/memory" && method === "GET") return json(res, 200, { entries: listUserMemory(dcfg.dataDir), max: MAX_MEMORIES, maxChars: MAX_MEMORY_CHARS });
    if (path === "/api/memory" && method === "POST") {
      const body = await readJson(req);
      const r = addUserMemory(dcfg.dataDir, typeof body["text"] === "string" ? body["text"] : "", new Date(), { allowSimilar: body["allowSimilar"] === true });
      if (!r.ok && r.similar) return json(res, 409, { error: r.error, similar: r.similar });
      if (!r.ok) throw new HttpError(400, r.error);
      return json(res, 201, { entry: r.entry });
    }
    const memoryMatch = /^\/api\/memory\/([a-f0-9]{16})$/.exec(path);
    if (memoryMatch && isMemoryId(memoryMatch[1] as string)) {
      if (method === "PATCH") {
        const body = await readJson(req);
        const r = updateUserMemory(dcfg.dataDir, memoryMatch[1] as string, typeof body["text"] === "string" ? body["text"] : "");
        if (!r) throw new HttpError(404, "No such memory.");
        if (!r.ok) throw new HttpError(400, r.error);
        return json(res, 200, { entry: r.entry });
      }
      if (method === "DELETE") {
        if (!removeUserMemory(dcfg.dataDir, memoryMatch[1] as string)) throw new HttpError(404, "No such memory.");
        return json(res, 200, { deleted: true });
      }
    }

    // The visible to-do list of a chat (kept by agent mode; the owner may also clear it).
    const todoMatch = /^\/api\/chats\/([a-f0-9]{16})\/todos$/.exec(path);
    if (todoMatch) {
      const cid = todoMatch[1] as string;
      if (!store.get(cid)) throw new HttpError(404, "No such chat.");
      if (method === "GET") return json(res, 200, { items: listTodos(dcfg.dataDir, cid) });
      if (method === "PUT") {
        const r = setTodos(dcfg.dataDir, cid, (await readJson(req))["items"]);
        if (!r.ok) throw new HttpError(400, r.error);
        return json(res, 200, { items: r.items });
      }
    }

    // Approval cards: the owner's answer to an action outside REO's own data.
    if (path === "/api/approvals" && method === "GET") {
      const chat = new URL(req.url ?? "/", "http://x").searchParams.get("chat");
      return json(res, 200, { approvals: approvals.list(chat && isChatId(chat) ? chat : undefined) });
    }
    const approvalMatch = /^\/api\/approvals\/([a-f0-9]{16})$/.exec(path);
    if (approvalMatch && method === "POST") {
      const body = await readJson(req);
      if (typeof body["approve"] !== "boolean") throw new HttpError(400, "Send approve: true or false.");
      const card = await approvals.decide(approvalMatch[1] as string, body["approve"]);
      if (!card) throw new HttpError(404, "That card is not waiting any more.");
      return json(res, 200, { approval: card });
    }

    // Background missions: list, look, cancel. Starting one is POST /api/chats/:id/ask with {"mission": true}.
    if (path === "/api/missions" && method === "GET") {
      const chat = new URL(req.url ?? "/", "http://x").searchParams.get("chat");
      return json(res, 200, { missions: missions.list(chat && isChatId(chat) ? chat : undefined).map(withApprovals), maxRunning: MAX_MISSIONS_RUNNING });
    }
    const missionMatch = /^\/api\/missions\/([a-f0-9]{16})(\/cancel)?$/.exec(path);
    if (missionMatch) {
      const mid = missionMatch[1] as string;
      if (!missionMatch[2] && method === "GET") {
        const v = missions.get(mid);
        if (!v) throw new HttpError(404, "No such mission.");
        return json(res, 200, { mission: withApprovals(v) });
      }
      if (missionMatch[2] && method === "POST") {
        const v = missions.cancel(mid);
        if (!v) throw new HttpError(404, "No such mission.");
        return json(res, 200, { mission: withApprovals(v) });
      }
    }

    const m = /^\/api\/chats\/([^/]+)(\/ask)?$/.exec(path);
    if (m) {
      const id = m[1] as string;
      if (!isChatId(id)) throw new HttpError(404, "No such chat.");
      if (!m[2] && method === "GET") {
        const c = store.get(id);
        if (!c) throw new HttpError(404, "No such chat.");
        return json(res, 200, c);
      }
      if (!m[2] && method === "PATCH") {
        const body = await readJson(req);
        const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
        const pinned = typeof body["pinned"] === "boolean" ? body["pinned"] : undefined;
        if (title === undefined && pinned === undefined) throw new HttpError(400, "Send a title or pinned.");
        if (title === "") throw new HttpError(400, "Type a name.");
        if (title !== undefined && maskForStorage(title) === WITHHELD) {
          throw new HttpError(400, "That name looks like it holds a secret, so it was not saved.");
        }
        const c = store.update(id, { ...(title !== undefined ? { title } : {}), ...(pinned !== undefined ? { pinned } : {}) });
        if (!c) throw new HttpError(404, "No such chat.");
        return json(res, 200, c);
      }
      if (!m[2] && method === "DELETE") {
        if (!store.delete(id)) throw new HttpError(404, "No such chat.");
        attachments.removeChat(id);
        return json(res, 200, { deleted: true });
      }
      if (m[2] && method === "POST") {
        const body = await readJson(req);
        const question = typeof body["question"] === "string" ? body["question"].trim() : "";
        const rawIds = Array.isArray(body["attachments"]) ? (body["attachments"] as unknown[]) : [];
        const attIds = [...new Set(rawIds.filter((v): v is string => typeof v === "string" && isAttachmentId(v)))];
        if (rawIds.length > MAX_FILES_PER_MESSAGE || attIds.length !== rawIds.length) throw new HttpError(400, `Attach up to ${MAX_FILES_PER_MESSAGE} files.`);
        if (!question && attIds.length === 0) throw new HttpError(400, "Type a question.");
        if (question.length > MAX_QUESTION_CHARS) throw new HttpError(400, "That question is too long.");
        const chat = store.get(id);
        if (!chat) throw new HttpError(404, "No such chat.");
        const currentMeta = attIds.map((a) => attachments.meta(id, a));
        if (currentMeta.some((a) => a === null)) throw new HttpError(400, "A file is missing. Attach it again.");
        const sentFiles = currentMeta.filter((a): a is NonNullable<typeof a> => a !== null);
        const history: ChatTurn[] = chat.messages.flatMap((x, i) => {
          if (x.error) return [];
          const asked = chat.messages[i - 1];
          const fromTool = x.role === "assistant" && asked?.role === "user" && parseToolLine(asked.text) !== null;
          const files = x.attachments?.length ? `[Attached: ${x.attachments.map((a) => a.name).join(", ")}]${x.text ? " " : ""}` : "";
          return [{ role: x.role, text: fromTool ? `${UNTRUSTED_MARK} ${x.text}` : files + x.text }];
        });
        // Files from earlier messages stay usable in follow-ups, newest first, within the prompt budget.
        const loaded = (a: { id: string; name: string; kind: string; status: string; note?: string }) => ({
          name: a.name, kind: a.kind, status: a.status, ...(a.note ? { note: a.note } : {}), text: attachments.text(id, a.id),
        });
        const earlierFiles = chat.messages.slice().reverse().flatMap((x) => (x.attachments ?? []).slice().reverse())
          .filter((a) => !attIds.includes(a.id) && a.status !== "blocked").slice(0, MAX_FILES_PER_MESSAGE).map(loaded);
        const attachmentInput: AttachmentsInput | undefined = sentFiles.length || earlierFiles.length ? { current: sentFiles.map(loaded), earlier: earlierFiles } : undefined;
        const hasFiles = sentFiles.length > 0;
        // Chat actions (docs/adr/004-chat-actions.md): REO's own rules decide what the message is (question, instruction, follow-up,
        // correction) BEFORE anything is stored or started. A question or a correction never starts work; a confirmed proposal
        // is gated by confirmGate here, so a refused or unconfirmed request leaves no trace in the chat file.
        const mayPlan = !hasFiles && body["mode"] !== "ask" && body["mission"] !== true && body["runJourneys"] !== true && parseToolLine(question) === null;
        const preCtrl = new AbortController();
        res.on("close", () => { if (!res.writableEnded) preCtrl.abort(); });
        const toolSettings = loadToolSettings(dcfg.dataDir);
        const mkToolCtx = (userText: string, confirmed = false, extra: { signal?: AbortSignal; onProgress?: (c: ChatCard) => void } = {}) => makeToolCtx(dcfg, {
          chatId: id, settings: toolSettings, confirmed, userText, ...(extra.signal ? { signal: extra.signal } : {}), ...(extra.onProgress ? { onProgress: extra.onProgress } : {}),
          deps: { ...(deps.native ? { native: deps.native } : {}), ...(deps.chatTools ?? {}), openIndex: deps.chatTools?.openIndex ?? openIndex },
        });
        const mkActionCtx = (confirmed: boolean, extra: { signal?: AbortSignal; emit?: (c: ChatCard) => void } = {}): ActionContext => ({
          cfg: dcfg, settings: toolSettings, chatId: id, lock, labDeps: deps.qaLab, healthDeps: deps.healthTools, signal: extra.signal, emit: extra.emit,
          pulls: {
            list: () => listPullsForAgent(dcfg, "open", false),
            explain: async (repoId, n) => ({ summary: (await prInsight.explainPreview(dcfg, repoId, n)).summary }),
            diff: (repoId, n) => pullDiff(dcfg, repoId, n, false, deps.repos?.pulls ?? {}),
          },
          toolCtx: (c) => mkToolCtx(question, c || confirmed, { ...(extra.signal ? { signal: extra.signal } : {}), ...(extra.emit ? { onProgress: extra.emit } : {}) }),
        });
        let actionPlan: Plan = { type: "pass", reason: "not planned" };
        if (mayPlan) {
          const lastBot = [...chat.messages].reverse().find((x) => x.role === "assistant");
          actionPlan = await planChat({
            message: question, history, cfg: dcfg, settings: toolSettings, lastCard: (lastBot?.card as ChatCard | undefined) ?? null, labRunning: isLabRunning(),
            complete: (r) => deps.complete({ ...r, sessionId: id, signal: r.signal ?? preCtrl.signal }), toolCtx: (t) => mkToolCtx(t),
          });
          if (actionPlan.type === "confirmed") {
            const gate = await describeGate(actionPlan.actionId, actionPlan.inputs, mkActionCtx(false));
            if (gate && "refused" in gate) actionPlan = { type: "answer", text: `I did not start it: ${gate.refused}` };
            else if (gate && !confirmGate(res, body, { action: `chat:${actionPlan.actionId}`, what: gate.what, where: gate.where, sends: gate.sends })) return;
          }
        }
        store.append(id, { role: "user", text: question, ...(hasFiles ? { attachments: sentFiles } : {}) });
        const notesOnly = body["notesOnly"] === true;
        const streaming = wantsNdjson(req);
        const trace: Step[] = [];
        let live: ((ev: unknown) => void) | null = null;
        if (streaming) live = startStream(res);
        // The client closing the request (the Stop button) aborts the model call in flight.
        const ctrl = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
        // Names the chat on every model call, for the usage record.
        const complete: CompleteFn = (r) => deps.complete({ ...r, sessionId: id, signal: r.signal ?? ctrl.signal });
        // Answer text is streamed as NDJSON "delta" events when the client asked for a stream.
        const onText = live ? (t: string): void => live?.({ type: "delta", text: t }) : undefined;
        const toolLine = hasFiles ? null : parseToolLine(question);
        const greeting = !hasFiles && !toolLine && body["mode"] !== "qa" && isGreetingOrIdentity(question);
        const info = toolLine ? null : await cachedBackend().catch(() => null);
        const backend = info?.label ?? "the model";
        const onStep = (step: Step): void => {
          const i = trace.findIndex((t) => t.id === step.id);
          if (i >= 0) trace[i] = step; else trace.push(step);
          live?.({ type: "step", step });
        };
        // "Do full QA on <app>": an explicit request, routed by plain rules before any model or the diff-based QA agent.
        // The engine drives the run; no model is given a click tool (docs/adr/002-full-qa-real-clicks.md).
        // It starts only from a confirmed proposal (the planner above); a plain message never starts it.
        const fullQa = actionPlan.type === "confirmed" && actionPlan.actionId === "fullqa.run" ? { app: String(actionPlan.inputs["app"] ?? "") } : null;
        if (fullQa) {
          const finish = (text: string, ok: boolean, result?: unknown): void => {
            const stored = store.append(id, { role: "assistant", text, sources: [], trace, ...(result ? { fullQa: result } : {}), ...(ok ? {} : { error: true }) });
            if (live) {
              live({ type: "agent", agent: "qa", label: "Full QA", state: ok ? "done" : "error" });
              live(ok ? { type: "answer", text, sources: [], chat: stored } : { type: "error", message: text, kind: "qa", chat: stored });
              return void res.end();
            }
            return json(res, 200, { ok, text, sources: [], agent: "full-qa", trace, ...(result ? { fullQa: result } : {}), chat: stored });
          };
          if (!lock.tryAcquire("full-qa")) return finish(`/${lock.running ?? "another heavy job"} is still running. Wait for it to finish, then ask again.`, false);
          live?.({ type: "agent", agent: "qa", label: "Full QA", state: "started" });
          let text: string;
          let ok = true;
          let result: unknown;
          try {
            const run = await runFullAppQa(dcfg, {
              app: fullQa.app, signal: ctrl.signal,
              onProgress: (event) => live?.({ type: "fullqa", event: event.kind === "done" ? { kind: "done", result: compactFullQa(event.result) } : event }),
            }, deps.fullQa ?? {});
            result = compactFullQa(run);
            text = fullQaSummary(run);
          } catch (e) {
            ok = false;
            text = e instanceof FullQaBusy ? e.message : `Full QA could not finish: ${((e as Error).message ?? "unknown error").split("\n")[0]}`;
          } finally {
            lock.release();
          }
          return finish(text, ok, result);
        }
        // The other chat actions: an answer, a proposal, a read, or a confirmed run with live progress and a result card.
        if (actionPlan.type !== "pass") {
          const plan = actionPlan;
          const finishAction = (text: string, card?: ChatCard, o: { error?: boolean; options?: { id: string; label: string; value: string }[] } = {}): void => {
            const needsInput = o.options?.length ? { question: "Choose one", options: o.options } : undefined;
            const stored = store.append(id, { role: "assistant", text, sources: [], trace, ...(card ? { card } : {}), ...(needsInput ? { needsInput } : {}), ...(o.error ? { error: true } : {}) });
            if (live) {
              live(o.error ? { type: "error", message: text, kind: "action", chat: stored } : { type: "answer", text, sources: [], ...(card ? { card } : {}), ...(needsInput ? { needsInput } : {}), chat: stored });
              return void res.end();
            }
            return json(res, 200, { ok: !o.error, text, sources: [], agent: "action", ...(card ? { card } : {}), ...(needsInput ? { needsInput } : {}), chat: stored });
          };
          if (plan.type === "answer") return finishAction(plan.text, plan.card, plan.options ? { options: plan.options } : {});
          if (plan.type === "propose") return finishAction(plan.text, plan.card);
          if (plan.type === "run" || plan.type === "confirmed") {
            live?.({ type: "agent", agent: "action", label: "Working on it", state: "started" });
            const r = await runAction(plan.actionId, plan.inputs, mkActionCtx(plan.type === "confirmed", { signal: ctrl.signal, ...(live ? { emit: (card: ChatCard) => live?.({ type: "card", card }) } : {}) }), { confirmed: plan.type === "confirmed" });
            live?.({ type: "agent", agent: "action", label: "Working on it", state: r.error ? "error" : "done" });
            return finishAction(r.text, r.card, r.error ? { error: true } : {});
          }
        }
        // QA requests go to the QA sub-agent (deterministic routing, no model call to decide).
        const modeIn = body["mode"] === "qa" || body["mode"] === "ask" ? (body["mode"] as RouteMode) : undefined;
        const runJourneys = body["runJourneys"] === true;
        const reply = (result: AnswerResult): void => {
          if (result.ok && result.trail) proposeStepList(dcfg.dataDir, maskForStorage(question), result.trail);
          const updated = store.append(id, { role: "assistant", text: result.text, sources: result.sources, trace, ...(result.created?.length ? { created: result.created } : {}), ...(result.needsInput ? { needsInput: result.needsInput } : {}), ...(result.ok ? {} : { error: true }) });
          if (live) {
            live(result.ok ? { type: "answer", text: result.text, sources: result.sources, ...(result.created?.length ? { created: result.created } : {}), ...(result.needsInput ? { needsInput: result.needsInput } : {}), chat: updated } : { type: "error", message: result.text, kind: result.error ?? null, chat: updated });
            return void res.end();
          }
          return json(res, 200, { ...result, chat: updated });
        };
        // A typed tool line runs the tool and shows its result: no model and no index.
        if (toolLine) return reply(await runToolLine(dcfg, toolLine, deps.native ?? {}, onStep));
        if (greeting) return reply({ ok: true, text: identityReply(info), sources: [] });
        // "remember ..." is handled here, with no model call: it stores a short fact in this machine's memory.
        const toRemember = !hasFiles && !toolLine && body["mission"] !== true ? parseRemember(question) : null;
        if (toRemember !== null) {
          const r = addUserMemory(dcfg.dataDir, toRemember);
          return reply(r.ok
            ? { ok: true, text: `Remembered: ${r.entry.text}\nYou can edit or delete it in Settings > Memory.`, sources: [] }
            : { ok: true, text: r.error, sources: [] });
        }
        if (!hasFiles && decideRoute(question, history, { mode: modeIn, runJourneys }).intent === "qa") {
          live?.({ type: "agent", agent: "qa", label: "QA agent", state: "started" });
          const h = openIndex();
          let out;
          try {
            out = await routeQa(
              { cfg: dcfg, db: h?.db ?? null, complete, backend, onStep: (s) => onStep(s) },
              { message: question, history, runJourneys, lastQa: lastQaResult(chat.messages) },
            );
          } finally {
            h?.release();
          }
          const qa = out.kind === "result" ? out.result : undefined;
          const needsInput = out.kind === "needs-input" ? { question: out.question, options: out.options } : undefined;
          const stored = store.append(id, { role: "assistant", text: out.text, sources: [], trace, ...(qa ? { qa } : {}), ...(needsInput ? { needsInput } : {}), ...(out.ok ? {} : { error: true }) });
          if (live) {
            live({ type: "agent", agent: "qa", label: "QA agent", state: out.ok ? "done" : "error" });
            if (out.kind === "result") live({ type: "qa", result: out.result });
            if (out.kind === "needs-input") live({ type: "needs-input", question: out.question, options: out.options });
            live(out.ok ? { type: "answer", text: out.text, sources: [], chat: stored } : { type: "error", message: out.text, kind: out.kind === "blocked" ? "blocked" : "qa", chat: stored });
            return void res.end();
          }
          return json(res, 200, { ok: out.ok, text: out.text, sources: [], agent: "qa", trace, ...(qa ? { qa } : {}), ...(needsInput ? { needsInput } : {}), ...(out.ok ? {} : { error: out.kind === "blocked" ? "blocked" : "qa" }), chat: stored });
        }
        const useWeb = body["webSearch"] === true && !notesOnly;
        // Agent mode (default on): the model may ask REO to run tools (read-only, creating REO's own items, approval cards). Off with {"agent": false}; never with Notes only.
        const agentOn = body["agent"] !== false && !notesOnly;
        const memory = notesOnly ? "" : memoryBlock(dcfg.dataDir);
        // A picked skill: only its id comes from the client (roles/skills.ts). Agent mode only.
        let skill = "";
        if (agentOn && typeof body["skill"] === "string" && body["skill"]) {
          const picked = pickedSkillPrompt(dcfg.root, body["skill"], generatedSkillsDir(dcfg.dataDir));
          skill = picked.prompt;
          if (picked.note) onStep({ id: "a0", kind: "context", status: "error", label: picked.note });
        }
        const toolSet = pickToolSet(question);
        /** The files of this chat the model may ask to open (never one that looked like a secret). */
        const chatFiles = () => {
          const all = [...chat.messages.flatMap((x) => x.attachments ?? []), ...sentFiles];
          const seen = new Set<string>();
          return all.filter((a) => a.status !== "blocked" && !seen.has(a.id) && seen.add(a.id)).map((a) => ({
            id: a.id, name: a.name,
            open: async (): Promise<void> => {
              const f = attachments.file(id, a.id);
              if (!f || !canOpen(f.ext)) throw new Error("REO does not open this kind of file for you.");
              const cmd = fileOpenCommand(f.path);
              await (deps.openFile ?? defaultLaunch)(cmd.command, cmd.args);
            },
          }));
        };
        /** What a run may do beyond reading: create items, and ask the owner to approve an action. */
        const agentExtras = (c: { signal: AbortSignal; creations: CreationLog; onCard?: (card: ApprovalCard) => void; maxLoopMs?: number; canAsk: boolean }) => ({
          chatId: id,
          creations: c.creations,
          ...(c.maxLoopMs ? { maxLoopMs: c.maxLoopMs } : {}),
          // Approval tools exist only when someone can see the card: a live stream, or a mission (shown by polling).
          ...(c.canAsk ? { actions: {
            approve: (r: { kind: "open_attachment" | "open_link" | "tool_action"; title: string; detail: string; run: () => Promise<string> }) =>
              approvals.request({ ...r, chatId: id, signal: c.signal, ...(c.onCard ? { onCard: c.onCard, onDecided: c.onCard } : {}) }),
            attachments: chatFiles,
            // REO's workspace tools for use_tool. A call that must be confirmed runs only inside the approval card above.
            hostTool: {
              prepare: async (tool: string, targs: Record<string, unknown>) => {
                const p = await prepareToolCall(tool, { ...targs, fromModel: true }, mkToolCtx(question));
                if (!p.ok) return p;
                const pv = p.preview;
                const sends = (pv?.sends ?? {}) as Record<string, unknown>;
                const text = typeof sends["command"] === "string" ? String(sends["command"]) : typeof sends["script"] === "string" ? String(sends["script"]) : "";
                const detail = [pv?.what ?? p.tool.description, pv ? `Where: ${pv.where}` : "", text ? `Command: ${text}` : "", pv?.diff ? `Change:\n${pv.diff}` : ""].filter(Boolean).join("\n");
                return { ok: true as const, needsConfirm: p.needsConfirm, title: p.tool.title, detail, changes: p.tool.risk === "changes-data" };
              },
              run: (tool: string, targs: Record<string, unknown>, confirmed: boolean) => runToolCall(tool, { ...targs, fromModel: true }, mkToolCtx(question, confirmed, { signal: c.signal })),
            },
            openLink: async (url: string): Promise<void> => {
              const cmd = browserCommand(url);
              await (deps.repos?.launch ?? defaultLaunch)(cmd.command, cmd.args);
            },
          } } : {}),
        });
        interface RunParts {
          complete: CompleteFn; onStep: (s: Step) => void; signal: AbortSignal; onText?: (t: string) => void;
          creations: CreationLog; onCard?: (card: ApprovalCard) => void; maxLoopMs?: number; canAsk: boolean;
          /** The open chat's to-do panel follows the list. A mission has no stream: the screen reads it again. */
          onTodos?: (items: unknown) => void;
        }
        const execute = (db: Db | null, c: RunParts): Promise<AnswerResult> => {
          const agent: AnswerDeps["agent"] | undefined = agentOn
            ? (a) => runAgent({ ...a, backend }, {
              cfg: dcfg, db, complete: c.complete, onStep: c.onStep, ...(deps.native ? { web: deps.native } : {}), webOn: useWeb,
              pulls: () => listPullsForAgent(dcfg, "open", false), signal: c.signal, ...(c.onText ? { onText: c.onText } : {}), ...agentExtras(c),
              toolSet, todos: {
                get: () => listTodos(dcfg.dataDir, id),
                set: (items) => {
                  const r = setTodos(dcfg.dataDir, id, items);
                  if (r.ok) c.onTodos?.(r.items);
                  return r;
                },
              },
            })
            : undefined;
          const common = { complete: c.complete, onStep: c.onStep, backend, backendId: info?.picked ?? null, signal: c.signal, ...(c.onText ? { onText: c.onText } : {}), ...(memory ? { memory } : {}), ...(skill ? { skill } : {}), ...(agent ? { agent } : {}) };
          return db && !useWeb
            ? answer(dcfg, db, { history, question, notesOnly, ...(attachmentInput ? { attachments: attachmentInput } : {}) }, common)
            : openAnswer(db, { history, question, webSearch: useWeb, ...(attachmentInput ? { attachments: attachmentInput } : {}) }, { ...common, ...(deps.native ? { web: deps.native } : {}) });
        };
        const runAll = async (c: RunParts): Promise<AnswerResult> => {
          const indexed = await withIndex((db) => execute(db, c));
          return indexed ?? (notesOnly ? { ok: false, text: NOTES_NEED_INDEX, sources: [] } : await execute(null, c));
        };

        // A background mission: the same run, but the engine keeps it going and writes the reply into the chat.
        if (body["mission"] === true) {
          if (!agentOn) return reply({ ok: false, text: "A mission needs Agent mode. Turn Agent on and try again.", sources: [] });
          const started = missions.start({
            chatId: id,
            title: maskForStorage(question),
            run: (m) => runAll({
              complete: (r) => deps.complete({ ...r, sessionId: id, signal: r.signal ?? m.signal }),
              onStep: m.onStep, signal: m.signal, creations: m.creations, maxLoopMs: MISSION_LOOP_MS, canAsk: true,
            }),
            onFinish: (view, result) => {
              if (view.status === "done" && result?.trail) proposeStepList(dcfg.dataDir, view.title, result.trail);
              store.append(id, {
                role: "assistant",
                text: result?.text ?? view.summary ?? "The mission ended.",
                sources: result?.sources ?? [], trace: view.steps, mission: view.id,
                ...(view.created.length ? { created: view.created } : {}),
                ...(result?.needsInput ? { needsInput: result.needsInput } : {}),
                ...(view.status === "failed" ? { error: true } : {}),
              });
            },
          });
          if (!started.ok) return reply({ ok: false, text: started.error, sources: [] });
          if (live) {
            live({ type: "mission", mission: withApprovals(started.mission) });
            return void res.end();
          }
          return json(res, 202, { ok: true, mission: withApprovals(started.mission) });
        }

        const creations = new CreationLog();
        const onCard = live ? (card: ApprovalCard): void => live?.({ type: "approval", approval: card }) : undefined;
        return reply(await runAll({ complete, onStep, signal: ctrl.signal, ...(onText ? { onText } : {}), creations, canAsk: !!live, ...(onCard ? { onCard } : {}), onTodos: (items) => live?.({ type: "todos", items }) }));
      }
    }

    if (path === "/api/command" && method === "POST") {
      const body = await readJson(req);
      const line = typeof body["line"] === "string" ? body["line"] : "";
      const chatId = typeof body["chatId"] === "string" && isChatId(body["chatId"]) ? body["chatId"] : null;
      const parsed = parseSlash(line, await commandTable());
      if (!parsed.ok) return json(res, 400, { ok: false, error: parsed.error });
      const argv = parsed.argv;
      if (parsed.heavy && !lock.tryAcquire(parsed.spec.name)) {
        return json(res, 409, { ok: false, busy: true, error: `/${lock.running ?? "another command"} is still running. Wait for it to finish.` });
      }
      const live = wantsNdjson(req) ? startStream(res) : null;
      let sent = 0;
      live?.({ type: "started", command: parsed.display });
      const onChunk = (chunk: string): void => {
        if (!live || sent >= MAX_STREAM_CHARS) return;
        const part = chunk.slice(0, MAX_STREAM_CHARS - sent);
        sent += part.length;
        live({ type: "output", chunk: part, ...(sent >= MAX_STREAM_CHARS ? { truncated: true } : {}) });
      };
      let r;
      try {
        r = await runProcess(argv, cfg.root, onChunk);
      } finally {
        if (parsed.heavy) lock.release();
      }
      const output = [r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n") || "(no output)";
      const text = r.timedOut ? `${output}\n\nStopped: it ran too long.` : output;
      if (chatId && store.get(chatId)) {
        store.append(chatId, { role: "user", text: parsed.display });
        store.append(chatId, { role: "assistant", text: "```\n" + text + "\n```", ...(r.code === 0 ? {} : { error: true }) });
      }
      if (live) {
        if (sent === 0) onChunk(text); // a runner that does not stream still shows its result
        live({ type: "done", ok: r.code === 0, code: r.code, command: parsed.display, ...(r.timedOut ? { timedOut: true } : {}), chat: chatId ? store.get(chatId) : null });
        return void res.end();
      }
      return json(res, 200, { ok: r.code === 0, code: r.code, command: parsed.display, output: text, chat: chatId ? store.get(chatId) : null });
    }

    if (path === "/api/feedback" && method === "POST") {
      const body = await readJson(req);
      const r = recordFeedback(dcfg.dataDir, body, (cid) => store.get(cid) !== null);
      if (!r.ok) throw new HttpError(r.status, r.error);
      return json(res, 200, { ok: true });
    }

    if (path === "/api/inbox" && method === "GET") return json(res, 200, buildInbox(dcfg));

    if (path === "/api/inbox/note" && method === "GET") {
      const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
      if (!isNoteId(id)) throw new HttpError(400, "That is not a note id.");
      const n = inboxNote(dcfg, id);
      if (!n) throw new HttpError(404, "No such note.");
      return json(res, 200, n);
    }

    const nm = /^\/api\/notes\/([^/]+)\/(status|undo)$/.exec(path);
    if (nm && method === "POST") {
      const id = nm[1] as string;
      if (!isNoteId(id)) throw new HttpError(400, "That is not a note id.");
      const body = await readJson(req);
      if (!loadVault(dcfg.vaultDir).notes.some((n) => n.meta.id === id)) throw new HttpError(404, "No such note.");
      if (nm[2] === "undo") {
        const snap = changed.get(id);
        if (!snap) throw new HttpError(409, "Nothing to undo for this note.");
        const r = revertNoteStatus(dcfg, snap, "chat");
        if (!r.ok) throw new HttpError(409, `Could not undo: ${r.reason}`);
        changed.delete(id);
        await reindex();
        return json(res, 200, { ok: true, id, status: snap.from });
      }
      const to = body["to"];
      if (to !== "active" && to !== "deprecated") throw new HttpError(400, "Use to: active or deprecated.");
      const from = body["from"];
      const FROM = ["proposed", "shadow", "active"];
      if (from !== undefined && (typeof from !== "string" || !FROM.includes(from))) throw new HttpError(400, "Bad from.");
      const r = setNoteStatus(dcfg, id, to, { via: "chat", ...(from ? { from: from as "proposed" | "shadow" | "active" } : {}) });
      if (!r.ok) {
        const status = r.code === "not-found" ? 404 : r.code === "invalid" ? 422 : 409;
        throw new HttpError(status, r.reason ?? "That change was refused.");
      }
      if (r.snapshot) {
        changed.set(id, r.snapshot);
        if (changed.size > MAX_UNDO) changed.delete(changed.keys().next().value as string);
      }
      await reindex();
      return json(res, 200, { ok: true, id, from: r.from, to: r.to, fields: r.changes.map((c) => c.field), undoable: !!r.snapshot });
    }


    throw new HttpError(404, "Not found.");
  }

  const server = createServer((req, res) => {
    const h = (): void => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", CSP);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Frame-Options", "DENY");
    };
    h();
    const fail = (status: number, message: string): void => json(res, status, { error: message });

    void (async () => {
      try {
        const portNum = req.socket.localPort ?? 0;
        const hosts = [`127.0.0.1:${portNum}`, `localhost:${portNum}`];
        const host = req.headers.host ?? "";
        if (!hosts.includes(host)) return fail(403, "Wrong host.");
        const origin = req.headers.origin;
        if (origin !== undefined && origin !== `http://${host}`) return fail(403, "Wrong origin.");

        const url = new URL(req.url ?? "/", `http://${host}`);
        const method = req.method ?? "GET";
        const supplied = url.searchParams.get("t");
        // The desktop shell opens "/landing.html?t=<token>" and a browser window opens "/?t=<token>". Both mean
        // the same thing: pair this browser, then show the app at "/". A wrong or old token is not an error page
        // of its own: it falls through to the normal pairing rules below (friendly page, never raw JSON).
        const isEntry = url.pathname === "/" || url.pathname === "/landing.html";
        if (method === "GET" && isEntry && supplied !== null && safeEqual(supplied, deps.token)) {
          res.writeHead(302, {
            "Set-Cookie": `${COOKIE_NAME}=${deps.token}; HttpOnly; SameSite=Strict; Path=/`,
            Location: "/",
          });
          return void res.end();
        }
        const cookie = cookieValue(req.headers.cookie, COOKIE_NAME);
        const paired = cookie !== null && safeEqual(cookie, deps.token);
        if (!paired && method === "GET" && PUBLIC_FILES.has(url.pathname)) {
          const pub = STATIC_FILES[url.pathname];
          const found = pub && [uiDir, PUBLIC_SOURCE_DIR].map((dir) => join(dir, pub.file)).find((f) => existsSync(f));
          if (pub && found) {
            res.writeHead(200, { "Content-Type": pub.type });
            return void res.end(readFileSync(found));
          }
        }
        if (!paired && method === "GET" && (isEntry || url.pathname === "/pair")) {
          // Pairing without a token link. A browser sends Sec-Fetch-* headers that a web page on another
          // site cannot forge: "none" means the person typed or bookmarked the address, "same-origin" with
          // user activation means they pressed the button on our own page. Anything else gets the plain page.
          const h = (n: string): string | undefined => { const v = req.headers[n]; return Array.isArray(v) ? v[0] : v; };
          const typed = isEntry && h("sec-fetch-site") === "none" && h("sec-fetch-mode") === "navigate" && (h("sec-fetch-dest") ?? "document") === "document";
          const pressed = url.pathname === "/pair" && h("sec-fetch-site") === "same-origin" && h("sec-fetch-mode") === "navigate" && h("sec-fetch-user") === "?1";
          if (typed || pressed) {
            res.writeHead(302, { "Set-Cookie": `${COOKIE_NAME}=${deps.token}; HttpOnly; SameSite=Strict; Path=/`, Location: "/" });
            return void res.end();
          }
          res.setHeader("X-Frame-Options", "DENY");
          res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
          return void res.end(PAIR_PAGE);
        }
        if (!paired) {
          // Page navigations get the friendly page; only API and fetch calls get JSON.
          const dest = req.headers["sec-fetch-dest"];
          const accept = String(req.headers["accept"] ?? "");
          const navigation = !url.pathname.startsWith("/api/") && method === "GET" && (dest === "document" || dest === "iframe" || (dest === undefined && accept.includes("text/html")));
          if (navigation) {
            res.setHeader("X-Frame-Options", "DENY");
            res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
            return void res.end(PAIR_PAGE);
          }
          return fail(401, "Open Guard from its own window.");
        }
        if (url.pathname === "/landing.html") {
          res.writeHead(302, { Location: "/" });
          return void res.end();
        }
        if (url.pathname === "/pair") {
          res.writeHead(302, { Location: "/" });
          return void res.end();
        }

        if (url.pathname.startsWith("/api/")) return await api(req, res, url.pathname, method);

        const liveMatch = /^\/live\/([a-zA-Z0-9._-]+)$/.exec(url.pathname);
        if (liveMatch && method === "GET") {
          const displayId = url.searchParams.get("display") || undefined;
          const html = renderLivePageDocument(cfg.dataDir, liveMatch[1]!, { mode: "standalone", ...(displayId ? { displayId } : {}) });
          if (!html) return fail(404, "Live page not found.");
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
          });
          return void res.end(html);
        }

        if (url.pathname === "/" && (method === "GET" || method === "HEAD") && !existsSync(join(uiDir, "index.html"))) {
          res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Retry-After": "3" });
          return void res.end(method === "HEAD" ? undefined : BUILDING_PAGE);
        }
        const entry = STATIC_FILES[url.pathname];
        if (entry && (method === "GET" || method === "HEAD")) {
          // The pair and building pages' assets also come from the source folder when there is no build.
          const dirs = PUBLIC_FILES.has(url.pathname) ? [uiDir, PUBLIC_SOURCE_DIR] : [uiDir];
          const file = dirs.map((dir) => join(dir, entry.file)).find((f) => existsSync(f));
          if (!file) return fail(404, "Not found.");
          res.writeHead(200, { "Content-Type": entry.type });
          return void res.end(method === "HEAD" ? undefined : readFileSync(file));
        }
        const assetMatch = /^\/assets\/([A-Za-z0-9._-]+)$/.exec(url.pathname);
        if (assetMatch && (method === "GET" || method === "HEAD")) {
          const name = assetMatch[1] ?? "";
          const file = join(uiDir, "assets", name);
          if (!existsSync(file)) return fail(404, "Not found.");
          const lower = name.toLowerCase();
          const type = lower.endsWith(".js")
            ? "text/javascript; charset=utf-8"
            : lower.endsWith(".css")
              ? "text/css; charset=utf-8"
              : lower.endsWith(".svg")
                ? "image/svg+xml"
                : lower.endsWith(".png")
                  ? "image/png"
                  : lower.endsWith(".woff2")
                    ? "font/woff2"
                    : "application/octet-stream";
          res.writeHead(200, { "Content-Type": type });
          return void res.end(method === "HEAD" ? undefined : readFileSync(file));
        }
        return fail(404, "Not found.");
      } catch (e) {
        if (res.headersSent) return void res.end();
        if (e instanceof HttpError) {
          if (e.status === 413) res.setHeader("Connection", "close");
          return fail(e.status, e.message);
        }
        return fail(500, "Something went wrong in Guard.");
      }
    })();
  });
  // Close the index handle with the server.
  server.on("close", () => { try { cached?.db.close(); } catch { /* already closed */ } cached = null; });
  // Closing the server stops every mission and declines every waiting card.
  server.on("close", () => { missions.cancelAll(); approvals.declineAll(); scheduler.stop(); });
  server.on("listening", () => scheduler.start());
  return server;
}
