// HTTP routes for /api/plugins/*, /api/n8n/*, /api/composio/*, /api/mcp-hub/*,
// /api/repo-library/*, /api/notebooklm/*, /api/knowledge-providers/*, and /api/team*.

import type { IncomingMessage, ServerResponse } from "node:http";
import { createBrain } from "../brain/select.ts";
import { scrubSecrets as scrubForError, validateApiKey } from "../brain/keystore.ts";
import {
  askRepoLibrary,
  compareRepoBranches,
  deleteRepoLibrarySnapshot,
  getRepoLibrarySnapshot,
  listRepoLibrarySnapshots,
  scanRepoBranchToLibrary,
} from "../library/repo-library.ts";
import {
  composioExecuteAction,
  composioKeyStore,
  composioListActions,
  composioListConnections,
  getComposioStatus,
} from "../plugins/composio.ts";
import {
  addCustomKnowledgeProvider,
  buildRepomixAiBundle,
  configureKnowledgeProvider,
  listKnowledgeProviders,
  removeCustomKnowledgeProvider,
  removeKnowledgeProviderKey,
  syncSnapshotToKnowledgeProvider,
} from "../plugins/knowledge-providers.ts";
import type { KnowledgeAuthHeader } from "../plugins/knowledge-providers.ts";
import {
  callExternalMcpTool,
  deleteExternalMcpServer,
  listExternalMcpServers,
  mcpToolIsReadOnly,
  probeExternalMcpServer,
  setMcpCredential,
  setMcpToolAccess,
  upsertExternalMcpServer,
} from "../plugins/mcp-hub.ts";
import { getN8nStatus, n8nKeyStore, n8nListExecutions, n8nListWorkflows, n8nTriggerWebhook, validateN8nEndpoint } from "../plugins/n8n.ts";
import {
  buildNotebookLmSourcePack,
  getNotebookLmStatus,
  notebookLmKeyStore,
  syncSnapshotToNotebookLm,
  validateNotebookLmEndpoint,
} from "../plugins/notebooklm.ts";
import { listPlugins, listTeamMembers, removeTeamMember, updatePlugin, upsertTeamMember } from "../plugins/store.ts";
import type { PluginId } from "../plugins/store.ts";
import type { GuardConfig } from "../types.ts";
import { HttpError, readJson, sendJson } from "./http.ts";

export interface PluginsRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  path: string;
  method: string;
  cfg: GuardConfig;
  confirmGate: (res: ServerResponse, body: Record<string, unknown>, a: { action: string; what: string; where: string; sends: unknown }) => boolean;
}

export async function handlePluginsRoute(c: PluginsRouteContext): Promise<boolean> {
  const { req, res, path, method, cfg: dcfg, confirmGate } = c;

  if (path === "/api/plugins" && method === "GET") {
    sendJson(res, 200, { plugins: listPlugins(dcfg.dataDir), team: listTeamMembers(dcfg.dataDir) });
    return true;
  }

  const pluginMatch = /^\/api\/plugins\/([^/]+)$/.exec(path);
  if (pluginMatch && method === "PUT") {
    const body = await readJson(req);
    const id = decodeURIComponent(pluginMatch[1] || "") as PluginId;
    let endpoint = typeof body["endpoint"] === "string" ? body["endpoint"].trim() : undefined;
    if (id === "n8n" && endpoint) {
      try {
        endpoint = validateN8nEndpoint(endpoint);
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Invalid n8n endpoint.");
      }
    }
    const updated = updatePlugin(dcfg.dataDir, id, {
      enabled: typeof body["enabled"] === "boolean" ? body["enabled"] : undefined,
      endpoint,
      scope: body["scope"] === "notify" || body["scope"] === "read_only" ? body["scope"] : undefined,
      hasCredential: typeof body["hasCredential"] === "boolean" ? body["hasCredential"] : undefined,
    });
    if (!updated) throw new HttpError(404, "Plugin not found.");
    sendJson(res, 200, { plugin: updated });
    return true;
  }

  if (path === "/api/n8n/status" && method === "GET") {
    sendJson(res, 200, await getN8nStatus(dcfg.dataDir));
    return true;
  }

  if (path === "/api/n8n/key" && method === "PUT") {
    const body = await readJson(req);
    const chk = validateApiKey(body["key"]);
    if (!chk.ok) throw new HttpError(400, chk.error);
    const keys = n8nKeyStore(dcfg.dataDir);
    await keys.set(chk.key);
    updatePlugin(dcfg.dataDir, "n8n", { hasCredential: true });
    sendJson(res, 200, { ok: true, ...(await getN8nStatus(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/n8n/key" && method === "DELETE") {
    await n8nKeyStore(dcfg.dataDir).remove();
    updatePlugin(dcfg.dataDir, "n8n", { hasCredential: false });
    sendJson(res, 200, { ok: true, ...(await getN8nStatus(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/n8n/workflows" && method === "GET") {
    try {
      sendJson(res, 200, { workflows: await n8nListWorkflows(dcfg.dataDir) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not list n8n workflows.");
    }
    return true;
  }

  if (path === "/api/n8n/executions" && method === "GET") {
    try {
      const wfId = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("workflowId") || undefined;
      sendJson(res, 200, { executions: await n8nListExecutions(dcfg.dataDir, wfId) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not list n8n executions.");
    }
    return true;
  }

  if (path === "/api/n8n/trigger" && method === "POST") {
    const body = await readJson(req);
    const pathOrUrl = typeof body["pathOrUrl"] === "string" ? body["pathOrUrl"].trim() : "";
    if (!pathOrUrl) throw new HttpError(400, "pathOrUrl is required.");
    const payload =
      body["payload"] && typeof body["payload"] === "object" && !Array.isArray(body["payload"])
        ? (body["payload"] as Record<string, unknown>)
        : {};
    const reqMethod = body["method"] === "GET" ? "GET" : "POST";
    try {
      if (!confirmGate(res, body, { action: "n8n", what: "Trigger an n8n workflow", where: `${reqMethod ?? "POST"} webhook ${pathOrUrl} on your n8n server`, sends: payload ?? {} })) return true;
      sendJson(res, 200, await n8nTriggerWebhook(dcfg.dataDir, { pathOrUrl, payload, method: reqMethod }));
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not trigger n8n webhook.");
    }
    return true;
  }

  if (path === "/api/composio/status" && method === "GET") {
    sendJson(res, 200, await getComposioStatus(dcfg.dataDir));
    return true;
  }

  if (path === "/api/composio/key" && method === "PUT") {
    const body = await readJson(req);
    const chk = validateApiKey(body["key"]);
    if (!chk.ok) throw new HttpError(400, chk.error);
    await composioKeyStore(dcfg.dataDir).set(chk.key);
    updatePlugin(dcfg.dataDir, "composio", { hasCredential: true });
    sendJson(res, 200, { ok: true, ...(await getComposioStatus(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/composio/key" && method === "DELETE") {
    await composioKeyStore(dcfg.dataDir).remove();
    updatePlugin(dcfg.dataDir, "composio", { hasCredential: false });
    sendJson(res, 200, { ok: true, ...(await getComposioStatus(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/composio/connections" && method === "GET") {
    try {
      sendJson(res, 200, { connections: await composioListConnections(dcfg.dataDir) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not list Composio connections.");
    }
    return true;
  }

  if (path === "/api/composio/actions" && method === "GET") {
    try {
      const apps = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("apps") || undefined;
      sendJson(res, 200, { actions: await composioListActions(dcfg.dataDir, { ...(apps ? { apps } : {}) }) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not list Composio actions.");
    }
    return true;
  }

  if (path === "/api/composio/execute" && method === "POST") {
    const body = await readJson(req);
    const actionName = typeof body["actionName"] === "string" ? body["actionName"].trim() : "";
    if (!actionName) throw new HttpError(400, "actionName is required.");
    const params = body["params"] && typeof body["params"] === "object" && !Array.isArray(body["params"])
      ? (body["params"] as Record<string, unknown>)
      : {};
    try {
      if (!confirmGate(res, body, { action: "composio", what: `Run the Composio action ${actionName}`, where: "Composio and the app connected to it", sends: params ?? {} })) return true;
      sendJson(res, 200, await composioExecuteAction(dcfg.dataDir, { actionName, params }));
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not execute Composio action.");
    }
    return true;
  }

  if (path === "/api/mcp-hub/servers" && method === "GET") {
    sendJson(res, 200, { servers: listExternalMcpServers(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/mcp-hub/servers" && method === "POST") {
    const body = await readJson(req);
    const name = typeof body["name"] === "string" ? body["name"].trim() : "";
    const transport = body["transport"] === "http" || body["transport"] === "sse" ? body["transport"] : "stdio";
    const command = typeof body["command"] === "string" ? body["command"].trim() : undefined;
    const args = Array.isArray(body["args"]) ? body["args"].map(String) : undefined;
    const url = typeof body["url"] === "string" ? body["url"].trim() : undefined;
    try {
      const server = upsertExternalMcpServer(dcfg.dataDir, {
        ...(typeof body["id"] === "string" ? { id: body["id"] } : {}),
        name,
        transport,
        ...(command ? { command } : {}),
        ...(args ? { args } : {}),
        ...(url ? { url } : {}),
        enabled: body["enabled"] !== false,
      });
      sendJson(res, 201, { ok: true, server });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Invalid MCP server configuration.");
    }
    return true;
  }

  const mcpProbeMatch = /^\/api\/mcp-hub\/servers\/([a-z0-9-]+)\/probe$/.exec(path);
  if (mcpProbeMatch && method === "POST") {
    try {
      const server = await probeExternalMcpServer(dcfg.dataDir, mcpProbeMatch[1]!);
      sendJson(res, 200, { ok: true, server });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not connect to MCP server.");
    }
    return true;
  }

  const mcpDelMatch = /^\/api\/mcp-hub\/servers\/([a-z0-9-]+)$/.exec(path);
  if (mcpDelMatch && method === "DELETE") {
    if (listExternalMcpServers(dcfg.dataDir).find((x) => x.id === mcpDelMatch[1])?.hasAuth) await setMcpCredential(dcfg.dataDir, mcpDelMatch[1]!, null);
    if (!deleteExternalMcpServer(dcfg.dataDir, mcpDelMatch[1]!)) throw new HttpError(404, "MCP server not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  const mcpTagMatch = /^\/api\/mcp-hub\/servers\/([a-z0-9-]+)\/(access|credential)$/.exec(path);
  if (mcpTagMatch && mcpTagMatch[2] === "access" && method === "PUT") {
    const body = await readJson(req);
    const access = body["access"];
    if (access !== "read" && access !== "write") throw new HttpError(400, "access must be read or write.");
    const server = setMcpToolAccess(dcfg.dataDir, mcpTagMatch[1]!, typeof body["toolName"] === "string" ? body["toolName"] : "", access);
    if (!server) throw new HttpError(404, "No such server or tool.");
    sendJson(res, 200, { server });
    return true;
  }
  if (mcpTagMatch && mcpTagMatch[2] === "credential" && (method === "PUT" || method === "DELETE")) {
    const token = method === "PUT" ? (await readJson(req))["token"] : null;
    if (method === "PUT" && typeof token !== "string") throw new HttpError(400, "Send the token as text.");
    try {
      const server = await setMcpCredential(dcfg.dataDir, mcpTagMatch[1]!, token as string | null);
      sendJson(res, 200, { server });
    } catch (e) {
      throw new HttpError(400, scrubForError(e instanceof Error ? e.message : "Could not save the credential.", [typeof token === "string" ? token : null]));
    }
    return true;
  }

  if (path === "/api/mcp-hub/call" && method === "POST") {
    const body = await readJson(req);
    const serverId = typeof body["serverId"] === "string" ? body["serverId"].trim() : "";
    const toolName = typeof body["toolName"] === "string" ? body["toolName"].trim() : "";
    const args = body["args"] && typeof body["args"] === "object" && !Array.isArray(body["args"])
      ? (body["args"] as Record<string, unknown>)
      : {};
    if (!serverId || !toolName) throw new HttpError(400, "serverId and toolName are required.");
    try {
      const target = listExternalMcpServers(dcfg.dataDir).find((x) => x.id === serverId);
      if (!mcpToolIsReadOnly(dcfg.dataDir, serverId, toolName) && !confirmGate(res, body, {
        action: "mcp", what: `Call the tool ${toolName} (not marked read only)`,
        where: target ? `MCP server ${target.name}: ${target.url ?? [target.command, ...(target.args ?? [])].join(" ")}` : serverId, sends: args ?? {},
      })) return true;
      sendJson(res, 200, { ok: true, result: await callExternalMcpTool(dcfg.dataDir, serverId, toolName, args) });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "External MCP tool call failed.");
    }
    return true;
  }

  if (path === "/api/repo-library" && method === "GET") {
    sendJson(res, 200, { snapshots: listRepoLibrarySnapshots(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/repo-library/scan" && method === "POST") {
    const body = await readJson(req);
    const repoId = typeof body["repoId"] === "string" ? body["repoId"].trim() : "";
    const branch = typeof body["branch"] === "string" ? body["branch"].trim() : undefined;
    if (!repoId) throw new HttpError(400, "repoId is required.");
    if (body["stream"] === false) {
      try {
        sendJson(res, 200, { ok: true, snapshot: scanRepoBranchToLibrary(dcfg, { repoId, ...(branch ? { branch } : {}) }) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Could not scan branch.");
      }
      return true;
    }
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
    try {
      const snapshot = scanRepoBranchToLibrary(
        dcfg,
        { repoId, ...(branch ? { branch } : {}) },
        (ev) => {
          if (ev.type !== "done") {
            res.write(JSON.stringify(ev) + "\n");
          }
        },
      );
      res.write(JSON.stringify({ type: "done", snapshot }) + "\n");
    } catch (e) {
      res.write(JSON.stringify({ type: "error", error: e instanceof Error ? e.message : "Could not scan branch." }) + "\n");
    }
    res.end();
    return true;
  }

  if (path === "/api/repo-library/diff" && method === "POST") {
    const body = await readJson(req);
    const repoId = typeof body["repoId"] === "string" ? body["repoId"].trim() : "";
    const fromBranch = typeof body["fromBranch"] === "string" ? body["fromBranch"].trim() : "";
    const toBranch = typeof body["toBranch"] === "string" ? body["toBranch"].trim() : "";
    if (!repoId || !fromBranch || !toBranch) throw new HttpError(400, "repoId, fromBranch, and toBranch are required.");
    try {
      sendJson(res, 200, compareRepoBranches(dcfg, { repoId, fromBranch, toBranch }));
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not compare branches.");
    }
    return true;
  }

  if (path === "/api/repo-library/ask" && method === "POST") {
    const body = await readJson(req);
    const id = typeof body["id"] === "string" ? body["id"].trim() : "";
    const question = typeof body["question"] === "string" ? body["question"].trim() : "";
    const useModel = body["useModel"] === true;
    if (!id || !question) throw new HttpError(400, "id and question are required.");
    try {
      const brain = useModel ? createBrain(dcfg) : null;
      sendJson(
        res,
        200,
        await askRepoLibrary(dcfg, {
          id,
          question,
          useModel,
          ...(brain ? { completeFn: brain.complete } : {}),
        }),
      );
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not query Repo Library.");
    }
    return true;
  }

  if (path === "/api/repo-library/export-notebooklm" && method === "POST") {
    const body = await readJson(req);
    const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
    const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
    if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
    try {
      sendJson(res, 200, buildNotebookLmSourcePack(dcfg, { snapshotId, ...(compareBranch ? { compareBranch } : {}) }));
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not build NotebookLM source pack.");
    }
    return true;
  }

  const repoLibMatch = /^\/api\/repo-library\/([a-z0-9_-]+)$/.exec(path);
  if (repoLibMatch && method === "GET") {
    const snap = getRepoLibrarySnapshot(dcfg.dataDir, repoLibMatch[1]!);
    if (!snap) throw new HttpError(404, "Repo Library snapshot not found.");
    sendJson(res, 200, { snapshot: snap });
    return true;
  }
  if (repoLibMatch && method === "DELETE") {
    if (!deleteRepoLibrarySnapshot(dcfg.dataDir, repoLibMatch[1]!)) throw new HttpError(404, "Repo Library snapshot not found.");
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/notebooklm/status" && method === "GET") {
    sendJson(res, 200, await getNotebookLmStatus(dcfg.dataDir));
    return true;
  }

  if (path === "/api/notebooklm/key" && method === "PUT") {
    const body = await readJson(req);
    const endpoint = typeof body["endpoint"] === "string" ? body["endpoint"].trim() : "";
    if (endpoint) {
      try {
        updatePlugin(dcfg.dataDir, "notebooklm", { endpoint: validateNotebookLmEndpoint(endpoint) });
      } catch (e) {
        throw new HttpError(400, e instanceof Error ? e.message : "Invalid NotebookLM bridge URL.");
      }
    }
    if (body["key"] !== undefined && String(body["key"]).trim() !== "") {
      const chk = validateApiKey(body["key"]);
      if (!chk.ok) throw new HttpError(400, chk.error);
      await notebookLmKeyStore(dcfg.dataDir).set(chk.key);
      updatePlugin(dcfg.dataDir, "notebooklm", { hasCredential: true });
    }
    sendJson(res, 200, { ok: true, ...(await getNotebookLmStatus(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/notebooklm/key" && method === "DELETE") {
    await notebookLmKeyStore(dcfg.dataDir).remove();
    updatePlugin(dcfg.dataDir, "notebooklm", { hasCredential: false });
    sendJson(res, 200, { ok: true, ...(await getNotebookLmStatus(dcfg.dataDir)) });
    return true;
  }

  if (path === "/api/notebooklm/sync" && method === "POST") {
    const body = await readJson(req);
    const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
    const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
    const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
    if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
    if (!confirmGate(res, body, { action: "notebooklm", what: "Send a repository source pack to NotebookLM", where: "your configured NotebookLM bridge", sends: { snapshotId, title, compareBranch, note: "The masked Markdown source pack of this snapshot" } })) return true;
    try {
      sendJson(
        res,
        200,
        await syncSnapshotToNotebookLm(dcfg, {
          snapshotId,
          ...(title ? { title } : {}),
          ...(compareBranch ? { compareBranch } : {}),
        }),
      );
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not sync to NotebookLM.");
    }
    return true;
  }

  if (path === "/api/knowledge-providers" && method === "GET") {
    sendJson(res, 200, { providers: await listKnowledgeProviders(dcfg.dataDir) });
    return true;
  }

  if (path === "/api/knowledge-providers/custom" && method === "POST") {
    const body = await readJson(req);
    const name = typeof body["name"] === "string" ? body["name"].trim() : "";
    const endpoint = typeof body["endpoint"] === "string" ? body["endpoint"].trim() : "";
    const authHeader: KnowledgeAuthHeader =
      body["authHeader"] === "x-api-key" || body["authHeader"] === "none" ? body["authHeader"] : "bearer";
    try {
      const provider = await addCustomKnowledgeProvider(dcfg.dataDir, {
        name,
        endpoint,
        authHeader,
        ...(typeof body["tagline"] === "string" ? { tagline: body["tagline"] } : {}),
        ...(typeof body["description"] === "string" ? { description: body["description"] } : {}),
        ...(typeof body["workspaceId"] === "string" ? { workspaceId: body["workspaceId"] } : {}),
        ...(typeof body["apiKey"] === "string" && body["apiKey"].trim() ? { apiKey: body["apiKey"] } : {}),
      });
      sendJson(res, 201, { ok: true, provider });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not add custom knowledge provider.");
    }
    return true;
  }

  const kpDelCustomMatch = /^\/api\/knowledge-providers\/custom\/([a-z0-9-]+)$/.exec(path);
  if (kpDelCustomMatch && method === "DELETE") {
    try {
      if (!(await removeCustomKnowledgeProvider(dcfg.dataDir, kpDelCustomMatch[1]!))) {
        throw new HttpError(404, "Custom knowledge provider not found.");
      }
      sendJson(res, 200, { ok: true });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, e instanceof Error ? e.message : "Could not remove custom provider.");
    }
    return true;
  }

  const kpConfigMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/config$/.exec(path);
  if (kpConfigMatch && method === "PUT") {
    const body = await readJson(req);
    const authHeader: KnowledgeAuthHeader | undefined =
      body["authHeader"] === "x-api-key" || body["authHeader"] === "none" || body["authHeader"] === "bearer"
        ? body["authHeader"]
        : undefined;
    try {
      const provider = await configureKnowledgeProvider(dcfg.dataDir, kpConfigMatch[1]!, {
        ...(typeof body["enabled"] === "boolean" ? { enabled: body["enabled"] } : {}),
        ...(typeof body["endpoint"] === "string" ? { endpoint: body["endpoint"] } : {}),
        ...(typeof body["workspaceId"] === "string" ? { workspaceId: body["workspaceId"] } : {}),
        ...(authHeader ? { authHeader } : {}),
        ...(typeof body["apiKey"] === "string" && body["apiKey"].trim() ? { apiKey: body["apiKey"] } : {}),
      });
      sendJson(res, 200, { ok: true, provider });
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not save provider settings.");
    }
    return true;
  }

  const kpKeyDelMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/key$/.exec(path);
  if (kpKeyDelMatch && method === "DELETE") {
    await removeKnowledgeProviderKey(dcfg.dataDir, kpKeyDelMatch[1]!);
    sendJson(res, 200, { ok: true });
    return true;
  }

  const kpExportMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/export-bundle$/.exec(path);
  if (kpExportMatch && method === "POST") {
    const body = await readJson(req);
    const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
    const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
    if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
    try {
      if (kpExportMatch[1] === "notebooklm") {
        sendJson(res, 200, buildNotebookLmSourcePack(dcfg, { snapshotId, ...(compareBranch ? { compareBranch } : {}) }));
      } else {
        sendJson(res, 200, buildRepomixAiBundle(dcfg, { snapshotId, ...(compareBranch ? { compareBranch } : {}) }));
      }
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not export bundle.");
    }
    return true;
  }

  const kpSyncMatch = /^\/api\/knowledge-providers\/([a-z0-9-]+)\/sync$/.exec(path);
  if (kpSyncMatch && method === "POST") {
    const body = await readJson(req);
    const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"].trim() : "";
    const title = typeof body["title"] === "string" ? body["title"].trim() : undefined;
    const compareBranch = typeof body["compareBranch"] === "string" ? body["compareBranch"].trim() : undefined;
    if (!snapshotId) throw new HttpError(400, "snapshotId is required.");
    if (kpSyncMatch[1] !== "repomix-bundle" && !confirmGate(res, body, { action: `knowledge:${kpSyncMatch[1]}`, what: "Send a repository snapshot to a knowledge provider", where: `the provider ${kpSyncMatch[1]} as configured under Plugins`, sends: { snapshotId, title, compareBranch, note: "The masked content of this snapshot" } })) return true;
    try {
      sendJson(
        res,
        200,
        await syncSnapshotToKnowledgeProvider(dcfg, kpSyncMatch[1]!, {
          snapshotId,
          ...(title ? { title } : {}),
          ...(compareBranch ? { compareBranch } : {}),
        }),
      );
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : "Could not sync to community provider.");
    }
    return true;
  }

  if (path === "/api/team" && method === "POST") {
    const body = await readJson(req);
    const name = typeof body["name"] === "string" ? body["name"].trim() : "";
    if (!name) throw new HttpError(400, "Engineer name is required.");
    const member = upsertTeamMember(dcfg.dataDir, {
      id: typeof body["id"] === "string" ? body["id"] : undefined,
      name,
      email: typeof body["email"] === "string" ? body["email"] : "",
      gitAlias: typeof body["gitAlias"] === "string" ? body["gitAlias"] : "",
      role: typeof body["role"] === "string" ? body["role"] : "Engineer",
      teamsWebhookOrId: typeof body["teamsWebhookOrId"] === "string" ? body["teamsWebhookOrId"] : "",
    });
    sendJson(res, 200, { member });
    return true;
  }

  const teamMatch = /^\/api\/team\/([^/]+)$/.exec(path);
  if (teamMatch && method === "DELETE") {
    const id = decodeURIComponent(teamMatch[1] || "");
    sendJson(res, 200, { removed: removeTeamMember(dcfg.dataDir, id) });
    return true;
  }

  return false;
}
