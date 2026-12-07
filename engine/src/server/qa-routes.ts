// HTTP routes for /api/qa/*, /api/qe/*, /api/defects*, /api/steps*, /api/followups*,
// /api/tasks*, /api/reports*, /api/export, /api/restore-points*, /api/notes/hygiene,
// /api/notes/lessons, /api/advisor, and /api/skills*.

import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { generatedSkillsDir } from "../agents/creations.ts";
import type { CompleteFn } from "../brain/client.ts";
import { createBrain } from "../brain/select.ts";
import type { HeavyLock } from "../chat/commands.ts";
import { adviseDeveloper } from "../chat/advisor.ts";
import { buildDailyDigest, DEFECT_STATUSES, generateDefectReportHtml, listDefects, listProductionDefects, saveDefectReportHtml, updateDefectStatus, upsertDefect } from "../defects/store.ts";
import type { DefectStatus } from "../defects/store.ts";
import { addFollowup, addTask, isItemId, listFollowups, listTasks, updateFollowup, updateTask } from "../followups/store.ts";
import type { Db } from "../index/db.ts";
import { maskOutgoing as maskOutgoingForConfirm } from "../mask/mask.ts";
import { listExternalMcpServers, probeExternalMcpServer, upsertExternalMcpServer } from "../plugins/mcp-hub.ts";
import { buildTeamsDefectPayload } from "../plugins/store.ts";
import { buildPrReadinessReport } from "../prs/manager.ts";
import {
  autonomousAppMcpExplore,
  deleteAppQaSuite,
  listAppQaSuites,
  runAppMcpQaSuite,
  upsertAppQaSuite,
} from "../qa/app-mcp-qa.ts";
import type { AppQaStep } from "../qa/app-mcp-qa.ts";
import { runBackendQaSuite } from "../qa/backend_qa.ts";
import { buildBugSheet } from "../qa/defects.ts";
import { crawlDesktopApp, probeDesktopCrawlers } from "../qa/desktop_crawler.ts";
import type { LiveSessionController } from "../qa/dsl.ts";
import { buildPrEvidencePacket, runEvidence } from "../qa/evidence.ts";
import { findFeatureEntry } from "../qa/feature_map.ts";
import { askAiAboutFailure, explainFailure } from "../qa/defect-insight.ts";
import { compactFullQa, fullQaSummary, getFullQaRun, listFullQaRuns } from "../qa/full-qa-store.ts";
import { FullQaBusy, runFullAppQa } from "../qa/full-qa.ts";
import type { FullQaDeps } from "../qa/full-qa.ts";
import { compareQaRuns, cuaDriverStatus, getQaRun, listGovernanceAndCost, listQaRuns, listQaSuite, safeQaScreenshotPath } from "../qa/harness_api.ts";
import { applyTriageDecision, loadQaHints } from "../qa/judge.ts";
import type { TriageAction } from "../qa/judge.ts";
import { runOpenApiChecks } from "../qa/openapi.ts";
import { draftJourneyFromRecording } from "../qa/recorder.ts";
import type { RecordedEvent } from "../qa/recorder.ts";
import { runSecurityProbes } from "../qa/security_probes.ts";
import { recommendDurableConstraint } from "../qe/constraints.ts";
import { analyzeRefinementAndKbDrift } from "../qe/refine.ts";
import { analyzeCommitTrajectory } from "../qe/trajectory.ts";
import { ExportError, exportFile } from "../reports/export.ts";
import { digestModel, parseView, qaRunModel, renderReport } from "../reports/views.ts";
import { getSkill, listSkills } from "../roles/skills.ts";
import type { SkillCategory } from "../roles/skills.ts";
import { listRestorePoints, restorePoint } from "../safety/restore-points.ts";
import { approveStepList, deleteStepList, getStepList, isStepListId, listStepLists, replayStepList, saveStepList, stepsFromRun } from "../steps/store.ts";
import type { GuardConfig } from "../types.ts";
import { findNoteHygiene } from "../vault/hygiene.ts";
import { suggestLessonsForRepos } from "../vault/lessons.ts";
import { loadVault } from "../vault/load.ts";
import { HttpError, readJson, sendJson } from "./http.ts";
import { listReports, readReport, safeReportPath } from "./inbox.ts";

export interface QaRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  lock: HeavyLock;
  liveQa: LiveSessionController;
  complete: CompleteFn;
  fullQa?: FullQaDeps;
  openIndex: () => { db: Db; release: () => void } | null;
  reindex: () => Promise<void>;
  confirmGate: (res: ServerResponse, body: Record<string, unknown>, a: { action: string; what: string; where: string; sends: unknown }) => boolean;
}

export async function handleQaRoute(c: QaRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg: dcfg, lock, liveQa, complete, fullQa, openIndex, reindex, confirmGate } = c;

  if (path === "/api/reports" && method === "GET") { sendJson(res, 200, { reports: listReports(dcfg) }); return true; }

  if (path === "/api/report" && method === "GET") {
    const p = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
    const hit = safeReportPath(dcfg, p);
    if (!hit) throw new HttpError(404, "No such report.");
    const r = readReport(hit.file);
    sendJson(res, 200, { path: hit.rel, name: hit.rel.split("/").pop(), kind: hit.kind, ...r });
    return true;
  }

  if (path === "/api/qa/runs" && method === "GET") { sendJson(res, 200, listQaRuns(dcfg)); return true; }

  if (path === "/api/qa/run" && method === "GET") {
    const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
    const detail = getQaRun(dcfg, id);
    if (!detail) throw new HttpError(404, "No such QA run.");
    const view = parseView(new URL(req.url ?? "/", "http://x").searchParams.get("view"));
    sendJson(res, 200, { ...detail, evidence: runEvidence(dcfg, detail), report: renderReport(qaRunModel(detail), view) });
    return true;
  }

  // Repeated steps: saved from a passed run; replay is dry unless {"run": true} is sent. Never calls a model.
  if (path === "/api/steps" && method === "GET") { sendJson(res, 200, { steps: listStepLists(dcfg.dataDir) }); return true; }
  if (path === "/api/steps" && method === "POST") {
    const body = await readJson(req);
    const runId = typeof body["runId"] === "string" ? body["runId"] : "";
    const detail = getQaRun(dcfg, runId);
    if (!detail) throw new HttpError(404, "No such QA run.");
    const steps = stepsFromRun(detail);
    if (!steps.length) throw new HttpError(409, "Only a run that passed can be saved as steps.");
    try {
      const name = typeof body["name"] === "string" && body["name"].trim() ? body["name"] : `Steps from ${runId}`;
      sendJson(res, 201, { steps: saveStepList(dcfg.dataDir, { name, sourceRunId: runId, steps }) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not save the steps.");
    }
    return true;
  }
  const stepsOne = /^\/api\/steps\/(st_[a-f0-9]{12})(\/approve)?$/.exec(path);
  if (stepsOne && stepsOne[2] && method === "POST") {
    const list = approveStepList(dcfg.dataDir, stepsOne[1] as string);
    if (!list) throw new HttpError(404, "No such step list.");
    sendJson(res, 200, { steps: list });
    return true;
  }
  if (stepsOne && !stepsOne[2] && method === "DELETE") {
    if (!deleteStepList(dcfg.dataDir, stepsOne[1] as string)) throw new HttpError(404, "No such step list.");
    sendJson(res, 200, { deleted: true });
    return true;
  }
  const stepsReplay = /^\/api\/steps\/([^/]+)\/replay$/.exec(path);
  if (stepsReplay && method === "POST") {
    const id = decodeURIComponent(stepsReplay[1] || "");
    const list = isStepListId(id) ? getStepList(dcfg.dataDir, id) : null;
    if (!list) throw new HttpError(404, "No such step list.");
    const body = await readJson(req);
    sendJson(res, 200, await replayStepList(dcfg, list, { dryRun: body["run"] !== true }));
    return true;
  }

  // Follow-ups and per-session tasks (stored on this machine; text with a secret is refused).
  if (path === "/api/followups" && method === "GET") {
    const st = new URL(req.url ?? "/", "http://x").searchParams.get("status");
    sendJson(res, 200, { followups: listFollowups(dcfg.dataDir, st === "open" || st === "done" ? st : undefined) });
    return true;
  }
  if (path === "/api/followups" && method === "POST") {
    const body = await readJson(req);
    try {
      sendJson(res, 201, { followup: addFollowup(dcfg.dataDir, { text: body["text"], owner: body["owner"], due: body["due"], link: body["link"] }) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not save the follow-up.");
    }
    return true;
  }
  const followupMatch = /^\/api\/followups\/([^/]+)$/.exec(path);
  if (followupMatch && method === "PATCH") {
    const body = await readJson(req);
    const id = decodeURIComponent(followupMatch[1] || "");
    try {
      const updated = isItemId(id) ? updateFollowup(dcfg.dataDir, id, { status: body["status"], owner: body["owner"], due: body["due"], text: body["text"] }) : null;
      if (!updated) throw new HttpError(404, "Follow-up not found.");
      sendJson(res, 200, { followup: updated });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, e instanceof Error ? e.message : "Could not update the follow-up.");
    }
    return true;
  }
  if (path === "/api/tasks" && method === "GET") {
    const sid = new URL(req.url ?? "/", "http://x").searchParams.get("session") ?? "";
    sendJson(res, 200, { tasks: isItemId(sid) ? listTasks(dcfg.dataDir, sid) : [] });
    return true;
  }
  if (path === "/api/tasks" && method === "POST") {
    const body = await readJson(req);
    try {
      sendJson(res, 201, { task: addTask(dcfg.dataDir, body["sessionId"], body["text"]) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not save the task.");
    }
    return true;
  }
  const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
  if (taskMatch && method === "PATCH") {
    const body = await readJson(req);
    const id = decodeURIComponent(taskMatch[1] || "");
    try {
      const updated = isItemId(id) ? updateTask(dcfg.dataDir, id, body["status"]) : null;
      if (!updated) throw new HttpError(404, "Task not found.");
      sendJson(res, 200, { task: updated });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, e instanceof Error ? e.message : "Could not update the task.");
    }
    return true;
  }

  if (path === "/api/qa/compare" && method === "GET") {
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    const cmp = compareQaRuns(dcfg, q.get("base") ?? "", q.get("head") ?? "");
    if (!cmp) throw new HttpError(404, "One or both QA runs were not found.");
    sendJson(res, 200, cmp);
    return true;
  }

  if (path === "/api/qa/suite" && method === "GET") { sendJson(res, 200, listQaSuite(dcfg)); return true; }
  if (path === "/api/qa/governance" && method === "GET") { sendJson(res, 200, listGovernanceAndCost(dcfg)); return true; }
  if (path === "/api/qa/driver" && method === "GET") { sendJson(res, 200, await cuaDriverStatus(dcfg)); return true; }
  if (path === "/api/qa/live/status" && method === "GET") {
    sendJson(res, 200, { ...liveQa.getSnapshot(), hints: loadQaHints(dcfg) });
    return true;
  }

  if (path === "/api/qa/live/control" && method === "POST") {
    const body = await readJson(req);
    const act = body["action"];
    if (act === "pause") { sendJson(res, 200, liveQa.pause()); return true; }
    if (act === "resume") { sendJson(res, 200, liveQa.resume()); return true; }
    if (act === "step") { sendJson(res, 200, liveQa.stepOver()); return true; }
    if (act === "abort") { sendJson(res, 200, liveQa.abort()); return true; }
    if (act === "hint") {
      const hint = typeof body["hint"] === "string" ? body["hint"].trim() : "";
      if (!hint) throw new HttpError(400, "Provide hint text.");
      sendJson(res, 200, liveQa.injectHint(hint));
      return true;
    }
    throw new HttpError(400, "Use action: pause, resume, step, hint, or abort.");
  }

  if (path === "/api/qa/triage" && method === "POST") {
    const body = await readJson(req);
    const act = body["action"];
    if (act !== "real_bug" && act !== "update_baseline" && act !== "flaky_hint") {
      throw new HttpError(400, "Use action: real_bug, update_baseline, or flaky_hint.");
    }
    const runId = typeof body["runId"] === "string" ? body["runId"] : "";
    const journey = typeof body["journey"] === "string" ? body["journey"] : "";
    const step = typeof body["step"] === "string" ? body["step"] : "";
    if (!runId || !journey || !step) throw new HttpError(400, "runId, journey, and step are required.");
    const resTriage = applyTriageDecision(dcfg, {
      action: act as TriageAction,
      runId,
      journey,
      step,
      ...(typeof body["expected"] === "string" ? { expected: body["expected"] } : {}),
      ...(typeof body["actual"] === "string" ? { actual: body["actual"] } : {}),
      ...(typeof body["width"] === "number" ? { width: body["width"] } : {}),
      ...(typeof body["screenshotPath"] === "string" ? { screenshotPath: body["screenshotPath"] } : {}),
      ...(typeof body["hint"] === "string" ? { hint: body["hint"] } : {}),
    });
    sendJson(res, resTriage.ok ? 200 : 400, resTriage);
    return true;
  }

  if (path === "/api/qa/evidence" && method === "GET") {
    const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
    const built = await buildPrEvidencePacket(dcfg, id);
    if (!built) throw new HttpError(404, "No such QA run.");
    sendJson(res, 200, built);
    return true;
  }

  if (path === "/api/qa/pr-readiness" && method === "GET") {
    const repo = new URL(req.url ?? "/", "http://x").searchParams.get("repo") ?? undefined;
    const h = openIndex();
    try {
      sendJson(res, 200, buildPrReadinessReport(dcfg, h?.db ?? null, { ...(repo ? { repo } : {}) }));
    } finally {
      h?.release();
    }
    return true;
  }

  if (path === "/api/qa/backend-check" && method === "POST") {
    sendJson(res, 200, await runBackendQaSuite(dcfg));
    return true;
  }

  if (path === "/api/qa/record/draft" && method === "POST") {
    const body = await readJson(req);
    const id = typeof body["id"] === "string" ? body["id"].trim() : "";
    const title = typeof body["title"] === "string" ? body["title"].trim() : "";
    const area = typeof body["area"] === "string" ? body["area"].trim() : "ui";
    const events = Array.isArray(body["events"]) ? (body["events"] as RecordedEvent[]) : [];
    if (!id || !title) throw new HttpError(400, "id and title are required.");
    sendJson(res, 200, draftJourneyFromRecording(dcfg, {
      id,
      title,
      area,
      tier: body["tier"] === 1 ? 1 : 0,
      events,
      writeProposal: body["writeProposal"] === true,
    }));
    return true;
  }

  if (path === "/api/advisor" && method === "GET") {
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    const query = q.get("q") ?? "";
    if (!query.trim()) throw new HttpError(400, "Missing query q.");
    const repo = q.get("repo") ?? undefined;
    const filePath = q.get("path") ?? undefined;
    const h = openIndex();
    try {
      sendJson(res, 200, adviseDeveloper(dcfg, h?.db ?? null, query, { ...(repo ? { repo } : {}), ...(filePath ? { path: filePath } : {}) }));
    } finally {
      h?.release();
    }
    return true;
  }

  if (path === "/api/skills" && method === "GET") {
    const cat = new URL(req.url ?? "/", "http://x").searchParams.get("category");
    const valid = cat === "security" || cat === "qa" || cat === "qe" || cat === "core" ? (cat as SkillCategory) : undefined;
    sendJson(res, 200, { skills: listSkills(dcfg.root, valid, generatedSkillsDir(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/skill" && method === "GET") {
    const name = new URL(req.url ?? "/", "http://x").searchParams.get("name") ?? "";
    const skill = getSkill(dcfg.root, name, generatedSkillsDir(dcfg.dataDir));
    if (!skill) throw new HttpError(404, "No such skill.");
    sendJson(res, 200, skill);
    return true;
  }

  if (path === "/api/qe/trajectory" && method === "GET") {
    const repo = new URL(req.url ?? "/", "http://x").searchParams.get("repo") ?? undefined;
    const h = openIndex();
    try {
      sendJson(res, 200, analyzeCommitTrajectory(dcfg, h?.db ?? null, { ...(repo ? { repo } : {}) }));
    } finally {
      h?.release();
    }
    return true;
  }

  if (path === "/api/qe/refine" && method === "GET") {
    const repo = new URL(req.url ?? "/", "http://x").searchParams.get("repo") ?? undefined;
    const h = openIndex();
    try {
      sendJson(res, 200, analyzeRefinementAndKbDrift(dcfg, h?.db ?? null, { ...(repo ? { repo } : {}) }));
    } finally {
      h?.release();
    }
    return true;
  }

  if (path === "/api/qa/bug-sheet" && method === "GET") {
    const id = new URL(req.url ?? "/", "http://x").searchParams.get("id") ?? "";
    const sheet = buildBugSheet(dcfg, id);
    if (!sheet) throw new HttpError(404, "No such QA run.");
    sendJson(res, 200, sheet);
    return true;
  }

  if (path === "/api/qa/openapi" && method === "POST") {
    const body = await readJson(req);
    const baseUrl = typeof body["baseUrl"] === "string" ? body["baseUrl"].trim() : "";
    const specText = typeof body["specText"] === "string" ? body["specText"] : "";
    if (!baseUrl) throw new HttpError(400, "baseUrl is required.");
    try {
      sendJson(res, 200, await runOpenApiChecks(dcfg, { baseUrl, specText }));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return true;
  }

  if (path === "/api/qa/security-probes" && method === "POST") {
    const body = await readJson(req);
    const baseUrl = typeof body["baseUrl"] === "string" ? body["baseUrl"].trim() : "";
    const paths = Array.isArray(body["paths"]) ? body["paths"].filter((p): p is string => typeof p === "string") : undefined;
    if (!baseUrl) throw new HttpError(400, "baseUrl is required.");
    try {
      sendJson(res, 200, await runSecurityProbes(dcfg, { baseUrl, ...(paths ? { paths } : {}) }));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return true;
  }

  if (path === "/api/qa/crawlers" && method === "GET") {
    sendJson(res, 200, await probeDesktopCrawlers(dcfg));
    return true;
  }

  if (path === "/api/qa/crawl" && method === "POST") {
    const body = await readJson(req);
    const matchTitle = typeof body["matchTitle"] === "string" ? body["matchTitle"].trim() : undefined;
    const dryRun = body["dryRun"] !== false;
    const maxActions = typeof body["maxActions"] === "number" ? body["maxActions"] : 5;
    try {
      sendJson(res, 200, await crawlDesktopApp(dcfg, { ...(matchTitle ? { matchTitle } : {}), dryRun, maxActions, tier: body["tier"] === 1 ? 1 : 0 }));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return true;
  }

  if (path === "/api/qa/features" && method === "GET") {
    const q = new URL(req.url ?? "/", "http://x").searchParams.get("q") ?? "";
    sendJson(res, 200, { features: findFeatureEntry(dcfg, q) });
    return true;
  }

  if (path === "/api/qe/constraint" && method === "POST") {
    const body = await readJson(req);
    const pattern = typeof body["pattern"] === "string" ? body["pattern"].trim() : "";
    if (!pattern) throw new HttpError(400, "pattern is required.");
    sendJson(res, 200, recommendDurableConstraint({
      pattern,
      occurrences: typeof body["occurrences"] === "number" ? body["occurrences"] : 1,
      mechanicallyDetectable: body["mechanicallyDetectable"] === true,
      canDesignOutInTypesOrApi: body["canDesignOutInTypesOrApi"] === true,
      isMultiStepProcedure: body["isMultiStepProcedure"] === true,
    }));
    return true;
  }

  if (path === "/api/defects" && method === "GET") {
    sendJson(res, 200, { defects: listDefects(dcfg.dataDir) });
    return true;
  }

  // Plain daily digest: new, recurring and acknowledged defects. Sample records are left out.
  if (path === "/api/defects/digest" && method === "GET") {
    const q = new URL(req.url ?? "/", "http://x").searchParams.get("date") ?? "";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : new Date().toISOString().slice(0, 10);
    const recs = listProductionDefects(dcfg.dataDir);
    const text = buildDailyDigest(recs, date);
    const view = parseView(new URL(req.url ?? "/", "http://x").searchParams.get("view"));
    const open = recs.filter((d) => d.status !== "fixed" && d.status !== "resolved" && d.status !== "false_positive");
    const counts = { total: recs.length, open: open.length, acknowledged: open.filter((d) => d.acknowledged === true).length, recurring: recs.filter((d) => (d.recurrenceCount ?? 1) > 1).length };
    sendJson(res, 200, { date, text, report: renderReport(digestModel(date, text, counts), view) });
    return true;
  }

  // Read-only: look-alike notes and notes not updated for a while. Nothing is changed.
  if (path === "/api/notes/hygiene" && method === "GET") {
    sendJson(res, 200, findNoteHygiene(loadVault(dcfg.vaultDir).notes));
    return true;
  }

  // Owner-triggered only: reads recent local session records and writes proposed notes. No model call.
  if (path === "/api/notes/lessons" && method === "POST") {
    const r = suggestLessonsForRepos(dcfg.vaultDir, dcfg.repos.map((x) => x.path));
    if (r.written.length) await reindex();
    sendJson(res, 200, { written: r.written.length, skippedDuplicate: r.skippedDuplicate, blocked: r.blocked });
    return true;
  }

  if (path === "/api/defects" && method === "POST") {
    const body = await readJson(req);
    const title = typeof body["title"] === "string" ? body["title"].trim() : "";
    if (!title) throw new HttpError(400, "Defect title is required.");
    const rec = upsertDefect(dcfg.dataDir, {
      appName: typeof body["appName"] === "string" ? body["appName"] : "SPIL AURA",
      branch: typeof body["branch"] === "string" ? body["branch"] : "development",
      commitSha: typeof body["commitSha"] === "string" ? body["commitSha"] : "",
      testedDate: typeof body["testedDate"] === "string" ? body["testedDate"] : undefined,
      testedBy: typeof body["testedBy"] === "string" ? body["testedBy"] : "QA Engineer",
      assignedTo: typeof body["assignedTo"] === "string" ? body["assignedTo"] : "",
      agentSource: (["qa", "review", "security", "api", "qe"].includes(String(body["agentSource"])) ? body["agentSource"] : "qa") as "qa" | "review" | "security" | "api" | "qe",
      severity: (["critical", "high", "medium", "low"].includes(String(body["severity"])) ? body["severity"] : "medium") as "critical" | "high" | "medium" | "low",
      title,
      expected: typeof body["expected"] === "string" ? body["expected"] : "",
      actual: typeof body["actual"] === "string" ? body["actual"] : "",
      reproSteps: Array.isArray(body["reproSteps"]) ? body["reproSteps"].map(String) : [],
      codeSuggestion: typeof body["codeSuggestion"] === "string" ? body["codeSuggestion"] : "",
      fileRef: typeof body["fileRef"] === "string" ? body["fileRef"] : "",
      evidencePaths: Array.isArray(body["evidencePaths"]) ? body["evidencePaths"].map(String) : [],
      sample: body["sample"] === true,
      fixture: body["fixture"] === true,
    });
    sendJson(res, 200, { defect: rec });
    return true;
  }

  // XLSX, Word, CSV and PDF downloads (the PDF is a real file, written by util/pdf.ts).
  if (path === "/api/export" && method === "POST") {
    const body = await readJson(req);
    try {
      sendJson(res, 200, await exportFile(dcfg, { kind: body["kind"], format: body["format"], runId: body["runId"], ids: body["ids"], text: body["text"] }));
    } catch (e) {
      if (e instanceof ExportError) throw new HttpError(400, e.message);
      throw e;
    }
    return true;
  }

  if (path === "/api/restore-points" && method === "GET") { sendJson(res, 200, { points: listRestorePoints(dcfg.dataDir) }); return true; }
  const restoreMatch = /^\/api\/restore-points\/(rp-\d{13}-[a-f0-9]{8})\/restore$/.exec(path);
  if (restoreMatch && method === "POST") {
    const point = restorePoint({ dataDir: dcfg.dataDir, vaultDir: dcfg.vaultDir }, restoreMatch[1] as string);
    if (!point) throw new HttpError(404, "No such restore point.");
    if (point.area === "vault") await reindex();
    sendJson(res, 200, { restored: point });
    return true;
  }

  if (path === "/api/defects/report" && method === "POST") {
    const body = await readJson(req);
    const ids = Array.isArray(body["ids"]) ? body["ids"].map(String) : null;
    // Sample records never go into an exported report.
    const all = listProductionDefects(dcfg.dataDir);
    const filtered = ids && ids.length ? all.filter((d) => ids.includes(d.id)) : all;
    const html = generateDefectReportHtml(filtered, {
      appName: typeof body["appName"] === "string" ? body["appName"] : undefined,
      branch: typeof body["branch"] === "string" ? body["branch"] : undefined,
      generatedBy: typeof body["generatedBy"] === "string" ? body["generatedBy"] : undefined,
    });
    const outPath = saveDefectReportHtml(dcfg.root, html, typeof body["branch"] === "string" ? body["branch"] : "defects");
    sendJson(res, 200, { ok: true, path: outPath, html });
    return true;
  }

  if (path === "/api/defects/notify-teams" && method === "POST") {
    const body = await readJson(req);
    const recipientName = typeof body["recipientName"] === "string" && body["recipientName"].trim() ? body["recipientName"].trim() : "Engineering Team";
    const note = typeof body["note"] === "string" ? body["note"] : "";
    const ids = Array.isArray(body["ids"]) ? body["ids"].map(String) : [];
    // Sample records are never sent to people.
    const all = listProductionDefects(dcfg.dataDir);
    const picked = ids.length ? all.filter((d) => ids.includes(d.id)) : all.slice(0, 10);
    if (ids.length && !picked.length) throw new HttpError(400, "There are no real defects to send. Sample records are not sent.");
    // The same mask as model calls: a secret blocks the send; private values are replaced.
    const masked = maskOutgoingForConfirm(JSON.stringify(buildTeamsDefectPayload({ recipientName, note, defects: picked })));
    if (!masked.ok) throw new HttpError(400, `Not sent: the message looks like it holds a secret (${masked.blocked.map((b) => b.kind).join(", ")}).`);
    const payload = JSON.parse(masked.text) as Record<string, unknown>;
    const webhookUrl = typeof body["webhookUrl"] === "string" ? body["webhookUrl"].trim() : "";
    if (body["confirmed"] === true && webhookUrl.startsWith("https://")) {
      let host: string;
      try { host = new URL(webhookUrl).host; } catch { throw new HttpError(400, "That webhook address is not valid."); }
      if (!confirmGate(res, body, { action: "teams", what: `Send ${picked.length} defect(s) to Microsoft Teams`, where: `the webhook on ${host}`, sends: payload })) return true;
      const resp = await fetch(webhookUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!resp.ok) throw new HttpError(502, `Teams webhook returned HTTP ${resp.status}.`);
      const now = new Date().toISOString();
      for (const d of picked) updateDefectStatus(dcfg.dataDir, d.id, { status: "notified", sentTeamsAt: now });
      sendJson(res, 200, { ok: true, sent: true, count: picked.length, payload });
      return true;
    }
    sendJson(res, 200, { ok: true, sent: false, preview: payload });
    return true;
  }

  const defectMatch = /^\/api\/defects\/([^/]+)$/.exec(path);
  if (defectMatch && method === "PATCH") {
    const body = await readJson(req);
    const id = decodeURIComponent(defectMatch[1] || "");
    if (body["status"] !== undefined && !(DEFECT_STATUSES as readonly unknown[]).includes(body["status"])) throw new HttpError(400, "Unknown defect status.");
    const updated = updateDefectStatus(dcfg.dataDir, id, {
      status: body["status"] as DefectStatus | undefined,
      assignedTo: typeof body["assignedTo"] === "string" ? body["assignedTo"] : undefined,
      acknowledged: typeof body["acknowledged"] === "boolean" ? body["acknowledged"] : undefined,
      resolved: body["resolved"] === true ? true : undefined,
    });
    if (!updated) throw new HttpError(404, "Defect not found.");
    sendJson(res, 200, { defect: updated });
    return true;
  }

  if (path === "/api/qa/full" && method === "GET") {
    sendJson(res, 200, { runs: listFullQaRuns(dcfg.dataDir) });
    return true;
  }
  if (path === "/api/qa/full/run" && method === "POST") {
    const body = await readJson(req);
    const app = typeof body["app"] === "string" ? body["app"].trim() : "";
    const serverId = typeof body["serverId"] === "string" ? body["serverId"].trim() : undefined;
    const apiUrl = typeof body["apiUrl"] === "string" ? body["apiUrl"].trim() : undefined;
    const seed = typeof body["seed"] === "number" && Number.isFinite(body["seed"]) ? body["seed"] : undefined;
    if (!app && !serverId) throw new HttpError(400, "app or serverId is required.");
    if (!lock.tryAcquire("full-qa")) throw new HttpError(409, `${lock.running ?? "Another heavy job"} is still running.`);
    const ctrl = new AbortController();
    res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    try {
      const run = await runFullAppQa(
        dcfg,
        {
          app: app || serverId!,
          ...(serverId ? { serverId } : {}),
          ...(apiUrl ? { apiUrl } : {}),
          ...(seed !== undefined ? { seed } : {}),
          signal: ctrl.signal,
          onProgress: (event) => {
            if (!res.writableEnded) {
              res.write(JSON.stringify(event.kind === "done" ? { kind: "done", result: compactFullQa(event.result) } : event) + "\n");
            }
          },
        },
        fullQa ?? {},
      );
      if (!res.writableEnded) res.write(JSON.stringify({ kind: "complete", summary: fullQaSummary(run) }) + "\n");
    } catch (e) {
      if (!res.writableEnded) {
        res.write(JSON.stringify({ kind: "error", error: e instanceof FullQaBusy ? e.message : (e instanceof Error ? e.message : "Full QA failed.") }) + "\n");
      }
    } finally {
      lock.release();
    }
    res.end();
    return true;
  }
  // One failure explained from the saved run and a read-only code search; /ai asks the model, only on request.
  const fullFail = /^\/api\/qa\/full\/([^/]+)\/failures\/([A-Za-z0-9_-]{1,40})(\/ai)?$/.exec(path);
  if (fullFail && method === (fullFail[3] ? "POST" : "GET")) {
    const run = getFullQaRun(dcfg.dataDir, fullFail[1]!);
    const insight = run ? explainFailure(dcfg, run, fullFail[2]!) : null;
    if (!run || !insight) throw new HttpError(404, "No such Full QA failure.");
    if (!fullFail[3]) { sendJson(res, 200, { insight }); return true; }
    try {
      sendJson(res, 200, { answer: await askAiAboutFailure(complete, run, fullFail[2]!, insight) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message.split("\n")[0]! : "The AI could not answer.");
    }
    return true;
  }
  const fullRun = /^\/api\/qa\/full\/([^/]+)$/.exec(path);
  if (fullRun && method === "GET") {
    const run = getFullQaRun(dcfg.dataDir, fullRun[1]!);
    if (!run) throw new HttpError(404, "No such Full QA run.");
    sendJson(res, 200, { run });
    return true;
  }

  if (path === "/api/qa/artifact" && method === "GET") {
    const p = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
    const hit = safeQaScreenshotPath(dcfg, p);
    if (!hit) throw new HttpError(404, "No such QA artifact.");
    const ext = hit.toLowerCase();
    const type = ext.endsWith(".jpg") || ext.endsWith(".jpeg") ? "image/jpeg" : ext.endsWith(".webp") ? "image/webp" : "image/png";
    res.writeHead(200, { "Content-Type": type });
    res.end(readFileSync(hit));
    return true;
  }

  if (path === "/api/qa/app-mcp/suites" && method === "GET") {
    sendJson(res, 200, {
      suites: listAppQaSuites(dcfg.dataDir),
      servers: listExternalMcpServers(dcfg.dataDir),
    });
    return true;
  }

  if (path === "/api/qa/app-mcp/suites" && method === "POST") {
    const body = await readJson(req);
    try {
      const suite = upsertAppQaSuite(dcfg.dataDir, {
        ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
        name: typeof body["name"] === "string" ? body["name"] : "",
        ...(typeof body["description"] === "string" ? { description: body["description"] } : {}),
        serverId: typeof body["serverId"] === "string" ? body["serverId"] : "",
        ...(typeof body["appUrl"] === "string" ? { appUrl: body["appUrl"] } : {}),
        ...(body["selectors"] && typeof body["selectors"] === "object" && !Array.isArray(body["selectors"])
          ? { selectors: body["selectors"] as Record<string, string> }
          : {}),
        steps: Array.isArray(body["steps"]) ? (body["steps"] as AppQaStep[]) : [],
      });
      sendJson(res, 201, { ok: true, suite });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Invalid QA suite.");
    }
    return true;
  }

  const appQaDelMatch = /^\/api\/qa\/app-mcp\/suites\/([a-z0-9_-]+)$/.exec(path);
  if (appQaDelMatch && method === "DELETE") {
    if (!deleteAppQaSuite(dcfg.dataDir, appQaDelMatch[1]!)) throw new HttpError(404, "QA suite not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/qa/app-mcp/connect" && method === "POST") {
    const body = await readJson(req);
    const name = typeof body["name"] === "string" ? body["name"].trim() : "Target App MCP";
    const transport = body["transport"] === "http" || body["transport"] === "sse" ? body["transport"] : "http";
    const url = typeof body["url"] === "string" ? body["url"].trim() : undefined;
    const command = typeof body["command"] === "string" ? body["command"].trim() : undefined;
    const args = Array.isArray(body["args"]) ? body["args"].map(String) : undefined;
    try {
      const saved = upsertExternalMcpServer(dcfg.dataDir, {
        ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
        name,
        transport,
        ...(url ? { url } : {}),
        ...(command ? { command } : {}),
        ...(args ? { args } : {}),
        enabled: true,
      });
      const probed = await probeExternalMcpServer(dcfg.dataDir, saved.id);
      sendJson(res, 200, { ok: true, server: probed });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not connect to target app MCP server.");
    }
    return true;
  }

  if (path === "/api/qa/app-mcp/run" && method === "POST") {
    const body = await readJson(req);
    const suiteId = typeof body["suiteId"] === "string" ? body["suiteId"].trim() : undefined;
    const inlineSuite = body["suite"] && typeof body["suite"] === "object"
      ? (body["suite"] as { name: string; serverId: string; selectors?: Record<string, string>; steps: AppQaStep[] })
      : undefined;
    const runInput = {
      ...(suiteId ? { suiteId } : {}),
      ...(inlineSuite ? { suite: { ...inlineSuite, description: "", selectors: inlineSuite.selectors ?? {} } } : {}),
    };
    if (!confirmGate(res, body, { action: "app-mcp-run", what: "Run a UI test suite that clicks and types in the target app", where: "the connected target app", sends: runInput })) return true;
    if (body["stream"] === false) {
      try {
        sendJson(res, 200, await runAppMcpQaSuite(dcfg, runInput));
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "QA suite run failed.");
      }
      return true;
    }
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    try {
      await runAppMcpQaSuite(
        dcfg,
        runInput,
        { onProgress: (ev) => res.write(JSON.stringify(ev) + "\n") },
      );
    } catch (e) {
      res.write(JSON.stringify({ type: "error", error: e instanceof Error ? e.message : "QA suite run failed." }) + "\n");
    }
    res.end();
    return true;
  }

  if (path === "/api/qa/app-mcp/autonomous" && method === "POST") {
    const body = await readJson(req);
    const serverId = typeof body["serverId"] === "string" ? body["serverId"].trim() : "";
    const goal = typeof body["goal"] === "string" ? body["goal"].trim() : undefined;
    const maxSteps = typeof body["maxSteps"] === "number" ? body["maxSteps"] : undefined;
    const useModel = body["useModel"] === true;
    const safeMode = body["safeMode"] !== false;
    const includeInputs = body["includeInputs"] !== false;
    const checkDiagnostics = body["checkDiagnostics"] !== false;
    const captureScreenshots = body["captureScreenshots"] !== false;
    if (!serverId) throw new HttpError(400, "serverId is required.");
    if (!confirmGate(res, body, { action: "app-mcp-autonomous", what: "Let REO click through the target app on its own", where: `the target app server ${listExternalMcpServers(dcfg.dataDir).find((x) => x.id === serverId)?.name ?? serverId}`, sends: { goal, maxSteps, safeMode, includeInputs, useModel } })) return true;
    const ctrl = new AbortController();
    res.on("close", () => { if (!res.writableEnded) ctrl.abort(); });
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    try {
      const brain = useModel ? createBrain(dcfg) : null;
      await autonomousAppMcpExplore(
        dcfg,
        {
          serverId,
          ...(goal ? { goal } : {}),
          ...(maxSteps ? { maxSteps } : {}),
          useModel,
          safeMode,
          includeInputs,
          checkDiagnostics,
          captureScreenshots,
          ...(brain ? { completeFn: brain.complete } : {}),
        },
        { onProgress: (ev) => { if (!res.writableEnded) res.write(JSON.stringify(ev) + "\n"); }, signal: ctrl.signal },
      );
    } catch (e) {
      if (!res.writableEnded) {
        res.write(JSON.stringify({ type: "error", error: e instanceof Error ? e.message : "Autonomous QA failed." }) + "\n");
      }
    }
    res.end();
    return true;
  }

  return false;
}
