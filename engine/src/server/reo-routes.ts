// HTTP routes for /api/reo/*: specialist agents, missions, custom creations,
// self-learning, 3-layer QA memory, automation rules, traces, benchmarks, and skill proposals.

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createCompositeTool,
  createCustomAgent,
  createGeneratedSkill,
  deleteCompositeTool,
  deleteCustomAgent,
  deleteGeneratedSkill,
  generatedSkillsDir,
  listCompositeTools,
  listCustomAgents,
  updateCompositeToolStatus,
  updateCustomAgentStatus,
} from "../agents/creations.ts";
import { abortMission, listActiveMissions, postMissionMessage } from "../agents/mission-control.ts";
import { getEffectiveAgents, saveAgentProfile } from "../agents/profiles.ts";
import { PREBUILT_AGENTS, routeIntentToAgents } from "../agents/registry.ts";
import type { AgentId } from "../agents/registry.ts";
import { runAgenticMission } from "../agents/runner.ts";
import { deleteAutomationRule, listAutomationRules, listCheckpoints, upsertAutomationRule } from "../automation/harness.ts";
import type { TriggerKind } from "../automation/harness.ts";
import {
  listMissionTraces,
  listModelBenchmarks,
  listSkillProposals,
  proposeSkillImprovement,
  reviewSkillProposal,
  runModelBenchmark,
} from "../automation/observatory_and_evals.ts";
import { listProductionDefects } from "../defects/store.ts";
import {
  deleteLesson,
  getLearnedRouting,
  loadLearningStore,
  recordFeedback as recordMissionFeedback,
  resetLearning,
} from "../learning/self-learning.ts";
import { addMemory, deleteMemory, listMemory, verifyMemory } from "../memory/qa-memory.ts";
import type { MemoryConfidence, MemoryLayer } from "../memory/qa-memory.ts";
import { listDiscoveredMcpTools } from "../plugins/mcp-hub.ts";
import { listSkills } from "../roles/skills.ts";
import { toolNeedsConfirmation } from "../safety/confirm.ts";
import { executeReoTool } from "../tools/execute.ts";
import { BUILTIN_TOOLS } from "../tools/registry.ts";
import type { GuardConfig } from "../types.ts";
import { loadVault } from "../vault/load.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

const NDJSON = "application/x-ndjson; charset=utf-8";

export interface ReoRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  confirmGate: (res: ServerResponse, body: Record<string, unknown>, a: { action: string; what: string; where: string; sends: unknown }) => boolean;
}

export async function handleReoRoute(c: ReoRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg: dcfg, confirmGate } = c;
  if (!path.startsWith("/api/reo/")) return false;

  if (path === "/api/reo/agents" && method === "GET") {
    const prebuilt = getEffectiveAgents(dcfg.dataDir).map((a) => ({ ...a, createdBy: "system" as const, origin: "built-in" as const }));
    const custom = listCustomAgents(dcfg.dataDir);
    const builtinTools = BUILTIN_TOOLS.map((t) => ({ ...t, createdBy: "system" as const, origin: "built-in" as const, status: "active" as const }));
    const compositeTools = listCompositeTools(dcfg.dataDir);
    const mcpTools = listDiscoveredMcpTools(dcfg.dataDir).map((t) => ({ ...t, createdBy: "system" as const, origin: "external-mcp" as const, status: "active" as const }));
    sendJson(res, 200, {
      agents: [...prebuilt, ...custom],
      tools: [...builtinTools, ...compositeTools, ...mcpTools],
    });
    return true;
  }

  const agentProfMatch = /^\/api\/reo\/agents\/([a-z]+)$/.exec(path);
  if (agentProfMatch && method === "PUT") {
    const id = agentProfMatch[1] as AgentId;
    if (!PREBUILT_AGENTS.some((a) => a.id === id)) throw new HttpError(404, "Agent not found.");
    const body = await readJson(req);
    const agent = saveAgentProfile(dcfg.dataDir, id, body);
    sendJson(res, 200, { ok: true, agent });
    return true;
  }

  if (path === "/api/reo/system" && method === "GET") {
    const { notes, problems } = loadVault(dcfg.vaultDir);
    sendJson(res, 200, {
      repos: dcfg.repos.map((r) => ({ id: r.id, label: r.module || r.id, path: r.path })),
      vaultNotes: notes.length,
      vaultProblems: problems.length,
      skillsCount: listSkills(dcfg.root, undefined, generatedSkillsDir(dcfg.dataDir)).length,
      defectsCount: listProductionDefects(dcfg.dataDir).length,
      guardrails: {
        readOnlyRepos: true,
        maskingGate: "100% synthetic block",
        localOnlyProbes: true,
        erpWritesBlocked: true,
      },
    });
    return true;
  }

  if (path === "/api/reo/notes" && method === "GET") {
    const { notes } = loadVault(dcfg.vaultDir);
    sendJson(res, 200, {
      notes: notes.map((n) => ({
        id: n.meta.id,
        title: n.meta.title || n.meta.id,
        type: n.meta.type,
        status: n.meta.status,
        audience: n.meta.audience,
        ref: n.meta.id,
        anchors: n.meta.code_anchors?.length ?? 0,
      })),
    });
    return true;
  }

  if (path === "/api/reo/route" && method === "POST") {
    const body = await readJson(req);
    const prompt = typeof body["prompt"] === "string" ? body["prompt"] : "";
    sendJson(res, 200, routeIntentToAgents(prompt, getLearnedRouting(dcfg.dataDir)));
    return true;
  }

  if (path === "/api/reo/mission" && method === "POST") {
    const body = await readJson(req);
    const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
    if (!prompt) throw new HttpError(400, "prompt is required.");
    const rawMid = typeof body["missionId"] === "string" ? body["missionId"].trim() : "";
    const missionId = rawMid && /^mission-[a-z0-9]+$/.test(rawMid) ? rawMid : undefined;
    const ac = new AbortController();
    req.on("close", () => ac.abort());
    res.writeHead(200, { "Content-Type": NDJSON, "Cache-Control": "no-store" });
    await runAgenticMission(
      dcfg,
      prompt,
      (ev) => {
        if (!res.writableEnded) res.write(JSON.stringify(ev) + "\n");
      },
      { ...(missionId ? { missionId } : {}), signal: ac.signal },
    );
    res.end();
    return true;
  }

  const missionMsgMatch = /^\/api\/reo\/mission\/(mission-[a-z0-9]+)\/message$/.exec(path);
  if (missionMsgMatch && method === "POST") {
    const body = await readJson(req);
    const text = typeof body["text"] === "string" ? body["text"] : "";
    const out = postMissionMessage(missionMsgMatch[1]!, text);
    if (!out.accepted) throw new HttpError(out.reason === "Mission is not active." ? 404 : 400, out.reason || "Rejected.");
    sendJson(res, 200, { ok: true, ...out });
    return true;
  }

  const missionStopMatch = /^\/api\/reo\/mission\/(mission-[a-z0-9]+)\/stop$/.exec(path);
  if (missionStopMatch && method === "POST") {
    if (!abortMission(missionStopMatch[1]!)) throw new HttpError(404, "Mission is not active.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  const missionFbMatch = /^\/api\/reo\/mission\/(mission-[a-z0-9-]+)\/feedback$/.exec(path);
  if (missionFbMatch && method === "POST") {
    const body = await readJson(req);
    const rating = body["rating"];
    if (rating !== "up" && rating !== "down") throw new HttpError(400, "rating must be 'up' or 'down'.");
    const note = typeof body["note"] === "string" ? body["note"] : undefined;
    try {
      recordMissionFeedback(dcfg.dataDir, missionFbMatch[1]!, rating, note);
      sendJson(res, 200, { ok: true });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return true;
  }

  if (path === "/api/reo/missions/active" && method === "GET") {
    sendJson(res, 200, { missions: listActiveMissions() });
    return true;
  }

  if (path === "/api/reo/create" && method === "POST") {
    const body = await readJson(req);
    const kind = body["kind"];
    const description = typeof body["description"] === "string" ? body["description"].trim() : "";
    const name = typeof body["name"] === "string" ? body["name"].trim() : undefined;
    if (!description) throw new HttpError(400, "description is required.");
    try {
      if (kind === "agent") {
        const item = createCustomAgent(dcfg.dataDir, dcfg.root, { description, ...(name ? { name } : {}), createdBy: "reo", origin: "chat" });
        sendJson(res, 201, { ok: true, kind, item });
        return true;
      }
      if (kind === "tool") {
        const item = createCompositeTool(dcfg.dataDir, dcfg.root, { description, ...(name ? { name } : {}), createdBy: "reo", origin: "chat" });
        sendJson(res, 201, { ok: true, kind, item });
        return true;
      }
      if (kind === "skill") {
        const skillName = (name || description.split(/\s+/).slice(0, 3).join("-")).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "qa-custom";
        const item = createGeneratedSkill(dcfg.dataDir, dcfg.root, {
          name: skillName,
          description,
          body: `# ${skillName}\n\n${description}\n\n1. Run targeted read-only checks cleanly.\n2. Record findings in Defects.`,
          origin: "chat",
        });
        sendJson(res, 201, { ok: true, kind, item });
        return true;
      }
      throw new HttpError(400, "kind must be agent, tool, or skill.");
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
  }

  const customAgentMatch = /^\/api\/reo\/custom-agents\/(custom-[a-z0-9-]+)$/.exec(path);
  if (customAgentMatch && method === "PATCH") {
    const body = await readJson(req);
    const st = body["status"];
    if (st !== "active" && st !== "disabled") throw new HttpError(400, "status must be active or disabled.");
    const updated = updateCustomAgentStatus(dcfg.dataDir, customAgentMatch[1]!, st);
    if (!updated) throw new HttpError(404, "Custom agent not found.");
    sendJson(res, 200, { ok: true, agent: updated });
    return true;
  }
  if (customAgentMatch && method === "DELETE") {
    if (!deleteCustomAgent(dcfg.dataDir, customAgentMatch[1]!)) throw new HttpError(404, "Custom agent not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  const customToolMatch = /^\/api\/reo\/custom-tools\/(reo_[a-z0-9_]+)$/.exec(path);
  if (customToolMatch && method === "PATCH") {
    const body = await readJson(req);
    const st = body["status"];
    if (st !== "active" && st !== "disabled") throw new HttpError(400, "status must be active or disabled.");
    const updated = updateCompositeToolStatus(dcfg.dataDir, customToolMatch[1]!, st);
    if (!updated) throw new HttpError(404, "Composite tool not found.");
    sendJson(res, 200, { ok: true, tool: updated });
    return true;
  }
  if (customToolMatch && method === "DELETE") {
    if (!deleteCompositeTool(dcfg.dataDir, customToolMatch[1]!)) throw new HttpError(404, "Composite tool not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  const genSkillMatch = /^\/api\/reo\/generated-skills\/([a-z0-9-]+)$/.exec(path);
  if (genSkillMatch && method === "DELETE") {
    if (!deleteGeneratedSkill(dcfg.dataDir, genSkillMatch[1]!)) throw new HttpError(404, "Generated skill not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/reo/learning" && method === "GET") {
    const store = loadLearningStore(dcfg.dataDir);
    const createdAgents = listCustomAgents(dcfg.dataDir).filter((a) => a.createdBy === "reo");
    const createdTools = listCompositeTools(dcfg.dataDir).filter((t) => t.createdBy === "reo");
    const createdSkills = listSkills(dcfg.root, undefined, generatedSkillsDir(dcfg.dataDir)).filter((s) => s.createdBy === "reo");
    sendJson(res, 200, {
      routing: store.routing,
      toolStats: store.toolStats,
      patterns: store.patterns.slice(0, 30),
      lessons: store.lessons,
      feedbackCount: store.feedback.length,
      createdItems: [
        ...createdAgents.map((a) => ({ kind: "agent", id: a.id, name: a.name, origin: a.origin, createdAt: a.createdAt })),
        ...createdTools.map((t) => ({ kind: "tool", id: t.id, name: t.name, origin: t.origin, createdAt: t.createdAt })),
        ...createdSkills.map((s) => ({ kind: "skill", id: s.name, name: s.name, origin: s.origin || "chat", createdAt: "" })),
      ],
    });
    return true;
  }

  const lessonDelMatch = /^\/api\/reo\/learning\/lessons\/(les-[a-z0-9]+)$/.exec(path);
  if (lessonDelMatch && method === "DELETE") {
    if (!deleteLesson(dcfg.dataDir, lessonDelMatch[1]!)) throw new HttpError(404, "Lesson not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/reo/learning/reset" && method === "POST") {
    const body = await readJson(req);
    if (body["confirm"] !== true) throw new HttpError(400, "confirm: true is required.");
    resetLearning(dcfg.dataDir);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/reo/memory" && method === "GET") {
    const qs = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
    const layer = qs.get("layer") as MemoryLayer | null;
    const confidence = qs.get("confidence") as MemoryConfidence | null;
    const query = qs.get("q") || undefined;
    sendJson(res, 200, {
      entries: listMemory(dcfg.dataDir, {
        ...(layer ? { layer } : {}),
        ...(confidence ? { confidence } : {}),
        ...(query ? { query } : {}),
      }),
    });
    return true;
  }

  if (path === "/api/reo/memory" && method === "POST") {
    const body = await readJson(req);
    const layer = body["layer"];
    const title = typeof body["title"] === "string" ? body["title"].trim() : "";
    const content = typeof body["content"] === "string" ? body["content"].trim() : "";
    if (layer !== "project" && layer !== "execution" && layer !== "procedural") {
      throw new HttpError(400, "layer must be project, execution, or procedural.");
    }
    if (!title || !content) throw new HttpError(400, "title and content are required.");
    const entry = addMemory(dcfg.dataDir, {
      layer,
      confidence: body["confidence"] === "verified" ? "verified" : "hypothesis",
      title,
      content,
      tags: Array.isArray(body["tags"]) ? body["tags"].map(String) : [],
      source: typeof body["source"] === "string" ? body["source"] : "manual",
    });
    sendJson(res, 201, { ok: true, entry });
    return true;
  }

  const memVerifyMatch = /^\/api\/reo\/memory\/(mem-[a-z0-9-]+)\/verify$/.exec(path);
  if (memVerifyMatch && method === "PUT") {
    const entry = verifyMemory(dcfg.dataDir, memVerifyMatch[1]!);
    if (!entry) throw new HttpError(404, "Memory entry not found.");
    sendJson(res, 200, { ok: true, entry });
    return true;
  }

  const memDelMatch = /^\/api\/reo\/memory\/(mem-[a-z0-9-]+)$/.exec(path);
  if (memDelMatch && method === "DELETE") {
    if (!deleteMemory(dcfg.dataDir, memDelMatch[1]!)) throw new HttpError(404, "Memory entry not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/reo/automation" && method === "GET") {
    sendJson(res, 200, { rules: listAutomationRules(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/reo/automation" && method === "POST") {
    const body = await readJson(req);
    const name = typeof body["name"] === "string" ? body["name"].trim() : "";
    const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
    if (!name || !prompt) throw new HttpError(400, "name and prompt are required.");
    const rule = upsertAutomationRule(dcfg.dataDir, {
      name,
      trigger: (typeof body["trigger"] === "string" ? body["trigger"] : "on_commit") as TriggerKind,
      ...(typeof body["schedule"] === "string" ? { schedule: body["schedule"] } : {}),
      prompt,
      enabled: body["enabled"] !== false,
    });
    sendJson(res, 201, { ok: true, rule });
    return true;
  }

  const autoRunMatch = /^\/api\/reo\/automation\/([a-z0-9-]+)\/run$/.exec(path);
  if (autoRunMatch && method === "POST") {
    const rule = listAutomationRules(dcfg.dataDir).find((r) => r.id === autoRunMatch[1]);
    if (!rule) throw new HttpError(404, "Automation rule not found.");
    const result = await runAgenticMission(dcfg, rule.prompt, () => {});
    const updated = upsertAutomationRule(dcfg.dataDir, {
      id: rule.id,
      lastRunAt: new Date().toISOString(),
      lastVerdict: result.verdict,
    });
    sendJson(res, 200, {
      ok: true,
      rule: updated,
      verdict: result.verdict,
      defectsCount: result.defects.length,
      checkpointId: result.checkpointId,
    });
    return true;
  }

  const autoMatch = /^\/api\/reo\/automation\/([a-z0-9-]+)$/.exec(path);
  if (autoMatch && method === "PUT") {
    const existing = listAutomationRules(dcfg.dataDir).find((r) => r.id === autoMatch[1]);
    if (!existing) throw new HttpError(404, "Automation rule not found.");
    const body = await readJson(req);
    const rule = upsertAutomationRule(dcfg.dataDir, { id: existing.id, ...body });
    sendJson(res, 200, { ok: true, rule });
    return true;
  }
  if (autoMatch && method === "DELETE") {
    if (!deleteAutomationRule(dcfg.dataDir, autoMatch[1]!)) throw new HttpError(404, "Automation rule not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/reo/checkpoints" && method === "GET") {
    sendJson(res, 200, { checkpoints: listCheckpoints(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/reo/tools/run" && method === "POST") {
    const body = await readJson(req);
    const tool = typeof body["tool"] === "string" ? body["tool"].trim() : "";
    const args = body["args"] && typeof body["args"] === "object" ? (body["args"] as Record<string, unknown>) : {};
    if (!tool) throw new HttpError(400, "tool is required.");
    const entry = BUILTIN_TOOLS.find((t) => t.id === tool);
    const composite = listCompositeTools(dcfg.dataDir).find((t) => t.id === tool);
    // Here every tool that is not known to be read only asks first.
    const ask = toolNeedsConfirmation(dcfg.dataDir, tool, args) ? !(composite && composite.riskTier === "read_only") : !!entry && entry.riskTier !== "read_only";
    if (ask && !confirmGate(res, body, {
      action: "tool-run", what: `Run the tool ${entry?.name ?? composite?.name ?? tool}`,
      where: composite ? `REO composite tool, steps: ${composite.steps.map((x) => x.tool).join(" -> ")}` : tool, sends: args,
    })) return true;
    try {
      sendJson(res, 200, await executeReoTool(dcfg, tool, args, { confirmed: ask }));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return true;
  }

  if (path === "/api/reo/traces" && method === "GET") {
    sendJson(res, 200, { traces: listMissionTraces(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/reo/benchmarks" && method === "GET") {
    sendJson(res, 200, { benchmarks: listModelBenchmarks(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/reo/benchmarks/run" && method === "POST") {
    const body = await readJson(req);
    const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
    if (!prompt) throw new HttpError(400, "prompt is required.");
    const providers = Array.isArray(body["providers"]) ? body["providers"].map(String) : undefined;
    const expectedKeywords = Array.isArray(body["expectedKeywords"]) ? body["expectedKeywords"].map(String) : undefined;
    try {
      const benchmark = await runModelBenchmark(dcfg, {
        prompt,
        ...(providers ? { providers } : {}),
        ...(expectedKeywords ? { expectedKeywords } : {}),
        liveCall: body["liveCall"] === true,
      });
      sendJson(res, 200, { ok: true, benchmark });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return true;
  }

  if (path === "/api/reo/skill-proposals" && method === "GET") {
    sendJson(res, 200, { proposals: listSkillProposals(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/reo/skill-proposals" && method === "POST") {
    const body = await readJson(req);
    const title = typeof body["title"] === "string" ? body["title"].trim() : "";
    const rationale = typeof body["rationale"] === "string" ? body["rationale"].trim() : "";
    const proposedPatchMarkdown = typeof body["proposedPatchMarkdown"] === "string" ? body["proposedPatchMarkdown"].trim() : "";
    const targetName = typeof body["targetName"] === "string" ? body["targetName"].trim() : "qe-ast-rules";
    if (!title || !rationale || !proposedPatchMarkdown) {
      throw new HttpError(400, "title, rationale, and proposedPatchMarkdown are required.");
    }
    const proposal = proposeSkillImprovement(dcfg.dataDir, {
      patternKey: typeof body["patternKey"] === "string" ? body["patternKey"] : title.toLowerCase().slice(0, 48),
      targetKind: body["targetKind"] === "vault_rule" ? "vault_rule" : "skill",
      targetName,
      title,
      rationale,
      proposedPatchMarkdown,
    });
    sendJson(res, 201, { ok: true, proposal });
    return true;
  }

  const propReviewMatch = /^\/api\/reo\/skill-proposals\/(prop-[a-z0-9-]+)$/.exec(path);
  if (propReviewMatch && method === "PUT") {
    const body = await readJson(req);
    const decision = body["decision"];
    if (decision !== "approved" && decision !== "dismissed") {
      throw new HttpError(400, "decision must be 'approved' or 'dismissed'.");
    }
    const proposal = reviewSkillProposal(dcfg.dataDir, propReviewMatch[1]!, decision, dcfg.vaultDir);
    if (!proposal) throw new HttpError(404, "Skill proposal not found.");
    sendJson(res, 200, { ok: true, proposal });
    return true;
  }

  return false;
}
