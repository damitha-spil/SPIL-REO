import { ago } from "@/lib/pulls";

export type StudioTab = "stage" | "source" | "displays";
export type ActionStatus = "pending" | "acked" | "failed";
export type ActionFilter = "all" | ActionStatus;

export interface LivePage {
  id: string;
  title: string;
  html: string;
  templateId?: string;
  state: Record<string, unknown>;
  revision: number;
  say: string;
  fault?: string | null;
  chatId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface LiveDisplay {
  id: string;
  name: string;
  agentsAllowed: boolean;
  lockedPageId: string | null;
  activePageId: string | null;
  pairedAt?: string;
  updatedAt?: string;
  lastPushedAt?: string;
  pairCode?: string;
  url?: string;
}

export interface LivePageAction {
  id: string;
  pageId: string;
  pageTitle?: string;
  action: string;
  data: Record<string, unknown>;
  status: ActionStatus | string;
  displayId?: string;
  stateRevision?: number;
  fault?: string;
  note?: string;
  createdAt?: string;
  ackedAt?: string;
}

export interface LivePageTemplateOption {
  id: string;
  label: string;
  title: string;
  description?: string;
  state: Record<string, unknown>;
  html: string;
}

export interface BackendTemplate {
  id: string;
  name?: string;
  description?: string;
  defaultTitle?: string;
  defaultState?: Record<string, unknown>;
  html?: string;
}

export interface LivePagesSummaryPayload {
  pages?: LivePage[];
  displays?: LiveDisplay[];
  actions?: LivePageAction[];
  templates?: BackendTemplate[];
}

export interface PushSkippedDisplay {
  displayId: string;
  name: string;
  reason: "agents_off" | "locked" | string;
  lockedPageId?: string;
}

export interface PushResponsePayload {
  ok?: boolean;
  pageId?: string;
  pushed?: LiveDisplay[];
  skipped?: PushSkippedDisplay[];
}

export const ALL_PAGES_FILTER = "__all_pages__";
export const ALL_DISPLAYS_PUSH = "__all_displays__";

export const TEMPLATE_PICKER_LABELS: Record<string, string> = {
  "pr-review-board": "PR Review Board",
  "qa-signoff": "QA Release Sign-Off",
  "defect-triage": "Defect Triage",
  blank: "Blank Starter",
};

export const FALLBACK_TEMPLATES: readonly LivePageTemplateOption[] = [
  {
    id: "pr-review-board",
    label: "PR Review Board",
    title: "PR Review Board",
    state: {
      prTitle: "PR #142 — Harden session auth checks",
      branch: "feat/session-hardening -> main",
      status: "Pending Review",
      checksSummary: "Typecheck passed · Unit tests 48/48 passed",
      approvals: 0,
      lastComment: "Waiting for reviewer feedback.",
    },
    html: `<main><h1>PR Review Board</h1><p data-it-bind="prTitle"></p><div data-it-say></div></main>`,
  },
  {
    id: "qa-signoff",
    label: "QA Release Sign-Off",
    title: "QA Release Sign-Off",
    state: {
      release: "v2.4.0-rc1",
      environment: "staging",
      verdict: "Pending Sign-Off",
      smokePassed: false,
      regressionPassed: false,
      securityPassed: false,
      notes: "",
    },
    html: `<main><h1>QA Release Sign-Off</h1><p data-it-bind="verdict"></p><div data-it-say></div></main>`,
  },
  {
    id: "defect-triage",
    label: "Defect Triage",
    title: "Defect Triage Matrix",
    state: {
      defectId: "DEF-1042",
      summary: "Timeout under concurrent checkout load",
      severity: "high",
      priority: "P1",
      disposition: "open",
      owner: "unassigned",
    },
    html: `<main><h1>Defect Triage Matrix</h1><p data-it-bind="summary"></p><div data-it-say></div></main>`,
  },
  {
    id: "blank",
    label: "Blank Starter",
    title: "Blank Live Page",
    state: {
      heading: "Live Surface Ready",
      counter: 0,
      message: "Press Ping to send an action back to REO.",
    },
    html: `<main><h1 data-it-bind="heading">Live Surface Ready</h1><div data-it-say></div></main>`,
  },
];

export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function safeAgo(iso?: string): string {
  return iso ? ago(iso) : "unknown";
}

export function displayLabel(d: LiveDisplay): string {
  return d.name?.trim() || d.id;
}

export function actionStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "acked":
      return "default";
    case "failed":
      return "destructive";
    case "pending":
    default:
      return "secondary";
  }
}

export function extractPageFromResponse(data: unknown): LivePage | null {
  if (!isPlainRecord(data)) return null;
  const candidate = isPlainRecord(data.page) ? data.page : data;
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  return {
    id: candidate.id,
    title: typeof candidate.title === "string" ? candidate.title : "Untitled Live Page",
    html: typeof candidate.html === "string" ? candidate.html : "",
    ...(typeof candidate.templateId === "string" ? { templateId: candidate.templateId } : {}),
    state: isPlainRecord(candidate.state) ? candidate.state : {},
    revision: typeof candidate.revision === "number" ? candidate.revision : 1,
    say: typeof candidate.say === "string" ? candidate.say : "",
    ...(candidate.fault === null || typeof candidate.fault === "string" ? { fault: candidate.fault } : {}),
    ...(typeof candidate.chatId === "string" ? { chatId: candidate.chatId } : {}),
    ...(typeof candidate.createdAt === "string" ? { createdAt: candidate.createdAt } : {}),
    ...(typeof candidate.updatedAt === "string" ? { updatedAt: candidate.updatedAt } : {}),
  };
}

export function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value ?? {})
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

export function buildFallbackRenderedHtml(page: LivePage): string {
  const initialStateJson = escapeJsonForScript(page.state ?? {});
  const initialRevision = typeof page.revision === "number" ? page.revision : 0;
  const initialSayJson = escapeJsonForScript(page.say ?? "");
  const bridgeScript = `<script>
(function(){
  var listeners = [];
  var currentState = ${initialStateJson};
  var currentRevision = ${initialRevision};
  var currentSay = ${initialSayJson};
  window.It = window.It || {
    state: currentState,
    revision: currentRevision,
    say: currentSay,
    action: function(action, data){
      window.parent.postMessage({ type: "it:action", pageId: ${escapeJsonForScript(page.id)}, action: String(action || "action"), data: data && typeof data === "object" && !Array.isArray(data) ? data : (data === undefined ? {} : { value: data }), stateRevision: currentRevision }, "*");
    },
    fault: function(message){
      window.parent.postMessage({ type: "it:fault", pageId: ${escapeJsonForScript(page.id)}, message: String(message || "Live page fault"), stateRevision: currentRevision }, "*");
    },
    onState: function(fn){
      if (typeof fn === "function") listeners.push(fn);
    }
  };
  window.addEventListener("message", function(ev){
    if (ev.data && ev.data.type === "it:state") {
      currentState = ev.data.state || {};
      currentRevision = typeof ev.data.revision === "number" ? ev.data.revision : currentRevision;
      window.It.state = currentState;
      window.It.revision = currentRevision;
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](currentState, currentRevision); } catch (err) {
          window.parent.postMessage({ type: "it:fault", message: err && err.message ? err.message : String(err) }, "*");
        }
      }
    }
  });
  window.addEventListener("error", function(ev){
    window.parent.postMessage({ type: "it:fault", message: ev.message || "Script error" }, "*");
  });
})();
<\/script>`;

  const rawHtml = page.html || "";
  if (/<head\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head\b[^>]*>/i, (match) => `${match}\n${bridgeScript}`);
  }
  if (/<html\b[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${bridgeScript}</head>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${page.title.replace(/[<>&]/g, "")}</title>${bridgeScript}</head><body>${rawHtml}</body></html>`;
}
