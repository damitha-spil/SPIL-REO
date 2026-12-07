export interface PluginConfig {
  id: string;
  name: string;
  category: string;
  description: string;
  enabled: boolean;
  status: string;
  endpoint?: string;
}

export interface TeamMember {
  id: string;
  name: string;
  role: string;
  gitAlias: string;
  teamsWebhookOrId: string;
}

export interface N8nStatus {
  enabled: boolean;
  endpoint: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
}

export interface N8nWorkflow {
  id: string;
  name: string;
  active: boolean;
  updatedAt: string;
  tags: string[];
  webhookPaths: string[];
}

export interface N8nExecution {
  id: string;
  workflowId: string;
  status: string;
  startedAt: string;
  stoppedAt: string;
  mode: string;
}

export interface ComposioStatus {
  enabled: boolean;
  endpoint: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
}

export interface ComposioConnection {
  id: string;
  appName: string;
  status: string;
}

export interface ComposioAction {
  name: string;
  appName: string;
  displayName: string;
  description: string;
}

export interface ExternalMcpServer {
  id: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
  discoveredTools: Array<{ name: string; description: string; access?: "read" | "write" }>;
  hasAuth?: boolean;
  lastConnectedAt?: string;
  lastError?: string;
}

export interface NotebookLmStatus {
  enabled: boolean;
  endpoint: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
}

export interface LibrarySnapshotItem {
  id: string;
  repoId: string;
  branch: string;
  fileCount: number;
  symbolCount: number;
  docCount: number;
}

export interface CommunityKnowledgeProvider {
  id: string;
  name: string;
  tagline: string;
  kind: "notebook" | "rag" | "wiki" | "vault" | "bundle" | "custom";
  description: string;
  bestFor: string;
  defaultEndpoint: string;
  docsHint: string;
  authHeader: "bearer" | "x-api-key" | "none";
  envVar: string;
  requiresWorkspaceId?: boolean;
  workspaceLabel?: string;
  supportsRemoteSync: boolean;
  builtin: boolean;
  enabled: boolean;
  endpoint: string;
  workspaceId: string;
  keySource: "env" | "stored" | null;
  canStore: boolean;
  configured: boolean;
}

export const COMPOSIO_APPS = [
  { id: "jira", label: "Jira" },
  { id: "linear", label: "Linear" },
  { id: "slack", label: "Slack" },
  { id: "github", label: "GitHub" },
  { id: "notion", label: "Notion" },
] as const;

export const MCP_PRESETS = [
  {
    id: "github",
    label: "GitHub MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @modelcontextprotocol/server-github",
  },
  {
    id: "playwright",
    label: "Playwright MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @playwright/mcp@latest",
  },
  {
    id: "filesystem",
    label: "Filesystem MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @modelcontextprotocol/server-filesystem .",
  },
  {
    id: "postgres",
    label: "Postgres MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @modelcontextprotocol/server-postgres",
  },
  {
    id: "context7",
    label: "Context7 Docs MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @upstash/context7-mcp",
  },
  {
    id: "repomix",
    label: "Repomix MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y repomix --mcp",
  },
  {
    id: "memory",
    label: "Memory Graph MCP",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @modelcontextprotocol/server-memory",
  },
  {
    id: "seq-thinking",
    label: "Sequential Thinking",
    transport: "stdio" as const,
    commandOrUrl: "npx.cmd",
    args: "-y @modelcontextprotocol/server-sequential-thinking",
  },
];
