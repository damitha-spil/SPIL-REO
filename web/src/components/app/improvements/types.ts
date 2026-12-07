import type * as React from "react";
import { AlertTriangle, Bug, CheckCircle2, RotateCcw, XCircle } from "lucide-react";
import { ago } from "@/lib/pulls";

export type RsiLevel = "L1" | "L2";
export type RsiOutcomeKind = "accepted" | "false_positive" | "rejected" | "missed_bug" | "reverted";
export type RsiBenchmarkSplit = "dev" | "holdout";
export type RsiBenchmarkLabel = "real_bug" | "false_alarm" | "clean_change";
export type RsiMemoryOutcome = "worked" | "failed" | "rolled_back";
export type RsiTab = "proposals" | "outcomes" | "benchmark" | "drift";

export interface ExperimentMetricSet {
  precision?: number | null;
  recall?: number | null;
  f1?: number | null;
  falsePositives?: number | null;
  fp?: number | null;
  truePositives?: number | null;
  falseNegatives?: number | null;
  totalCases?: number | null;
}

export interface RsiExperiment {
  id: string;
  proposalId?: string;
  proposalTitle?: string;
  target?: string;
  level?: RsiLevel;
  split?: string;
  createdAt?: string;
  before?: ExperimentMetricSet;
  after?: ExperimentMetricSet;
  baseline?: ExperimentMetricSet;
  candidate?: ExperimentMetricSet;
  beforePrecision?: number | null;
  afterPrecision?: number | null;
  beforeRecall?: number | null;
  afterRecall?: number | null;
  beforeF1?: number | null;
  afterF1?: number | null;
  beforeFalsePositives?: number | null;
  afterFalsePositives?: number | null;
  safetyPass?: boolean;
  safetyPassed?: boolean;
  safetyNotes?: string;
  promotionEligible?: boolean;
  eligible?: boolean;
  verdict?: string;
  reason?: string;
}

export interface RsiProposal {
  id: string;
  level: RsiLevel | string;
  target: string;
  title: string;
  diagnosis: string;
  prediction: string;
  candidateContent?: string;
  diffPreview?: string;
  diff?: string;
  status: string;
  experimentId?: string;
  experiment?: RsiExperiment | null;
  latestExperiment?: RsiExperiment | null;
  createdAt?: string;
  decidedAt?: string;
  decisionReason?: string;
  sourceCluster?: {
    sourceEngine?: string;
    ruleId?: string;
    count?: number;
  };
}

export interface RsiFailureCluster {
  id?: string;
  sourceEngine: string;
  ruleId: string;
  count: number;
  sampleTitle?: string;
  lastSeenAt?: string;
}

export interface RsiOutcome {
  id: string;
  outcome: RsiOutcomeKind | string;
  sourceEngine?: string;
  ruleId?: string;
  repoId?: string;
  file?: string;
  line?: number | null;
  title?: string;
  snippet?: string;
  codeSnippet?: string;
  message?: string;
  notes?: string;
  reason?: string;
  createdAt?: string;
}

export interface RsiBenchmarkCase {
  id: string;
  split: RsiBenchmarkSplit | string;
  label: RsiBenchmarkLabel | string;
  repoId?: string;
  file?: string;
  ruleId?: string;
  title: string;
  snippet?: string;
  notes?: string;
  createdAt?: string;
}

export interface RsiHoldoutStats {
  count?: number;
  total?: number;
  sealed?: boolean;
  byLabel?: Record<string, number>;
  real_bug?: number;
  false_alarm?: number;
  clean_change?: number;
}

export interface RsiVersion {
  id?: string;
  versionId?: string;
  level?: RsiLevel | string;
  target: string;
  version?: string | number;
  proposalId?: string;
  title?: string;
  previousVersionId?: string | null;
  active?: boolean;
  status?: string;
  promotedAt?: string;
  createdAt?: string;
}

export interface RsiDriftAlert {
  id: string;
  versionId: string;
  target?: string;
  level?: RsiLevel | string;
  severity?: string;
  message?: string;
  reason?: string;
  baselineFpRate?: number | null;
  currentFpRate?: number | null;
  resolved?: boolean;
  status?: string;
  detectedAt?: string;
  createdAt?: string;
}

export interface RsiMemoryEntry {
  id: string;
  outcome: RsiMemoryOutcome | string;
  status?: string;
  level?: RsiLevel | string;
  target?: string;
  title?: string;
  summary?: string;
  lesson?: string;
  reason?: string;
  proposalId?: string;
  versionId?: string;
  createdAt?: string;
}

export interface RsiSummaryMetrics {
  totalOutcomes?: number;
  falsePositiveRate?: number;
  falsePositiveRatePct?: number;
  falsePositives?: number;
  devBenchmarkCount?: number;
  holdoutBenchmarkCount?: number;
  pendingProposals?: number;
  driftAlertCount?: number;
}

export interface RsiSummaryPayload {
  metrics?: RsiSummaryMetrics;
  stats?: RsiSummaryMetrics;
  totalOutcomes?: number;
  falsePositiveRate?: number;
  falsePositiveRatePct?: number;
  pendingProposals?: number;
  driftAlertCount?: number;
  proposals?: RsiProposal[];
  outcomes?: RsiOutcome[];
  failureClusters?: RsiFailureCluster[];
  clusters?: RsiFailureCluster[];
  devBenchmark?: RsiBenchmarkCase[];
  devCases?: RsiBenchmarkCase[];
  benchmarkCases?: RsiBenchmarkCase[];
  benchmarks?: RsiBenchmarkCase[];
  holdoutStats?: RsiHoldoutStats;
  holdoutSummary?: RsiHoldoutStats;
  holdoutCount?: number;
  experiments?: RsiExperiment[];
  activeVersions?: RsiVersion[];
  versions?: RsiVersion[];
  driftAlerts?: RsiDriftAlert[];
  alerts?: RsiDriftAlert[];
  memory?: RsiMemoryEntry[];
  memories?: RsiMemoryEntry[];
  rsiMemory?: RsiMemoryEntry[];
}

export const SAFETY_NOTICE = "L1 Knowledge & L2 Behaviour only · Human approval required · Masking & gates immutable";

export const OUTCOME_FILTERS: readonly (readonly [string, string])[] = [
  ["all", "All outcomes"],
  ["accepted", "Accepted"],
  ["false_positive", "False positive"],
  ["rejected", "Rejected"],
  ["missed_bug", "Missed bug"],
  ["reverted", "Reverted"],
];

export const MEMORY_FILTERS: readonly (readonly [string, string])[] = [
  ["all", "All memory"],
  ["worked", "Worked"],
  ["failed", "Failed"],
  ["rolled_back", "Rolled back"],
];

export function safeAgo(iso?: string): string {
  return iso ? ago(iso) : "unknown";
}

export function formatScorePct(value: number | null | undefined): string {
  if (typeof value !== "number" || Number.isNaN(value)) return "—";
  const pct = value <= 1 && value >= 0 ? value * 100 : value;
  return `${pct.toFixed(1)}%`;
}

export function formatFpRatePct(
  explicitPct: number | undefined,
  rawRate: number | undefined,
  outcomes: RsiOutcome[],
  totalOutcomes: number,
): string {
  if (typeof explicitPct === "number" && !Number.isNaN(explicitPct)) {
    return `${explicitPct.toFixed(1)}%`;
  }
  if (typeof rawRate === "number" && !Number.isNaN(rawRate)) {
    if (rawRate === 0) return "0.0%";
    const pct = rawRate <= 1 && rawRate > 0 ? rawRate * 100 : rawRate;
    return `${pct.toFixed(1)}%`;
  }
  if (totalOutcomes > 0 && outcomes.length > 0) {
    const fpCount = outcomes.filter((o) => o.outcome === "false_positive").length;
    return `${((fpCount / outcomes.length) * 100).toFixed(1)}%`;
  }
  return "0.0%";
}

export function formatCount(value: number | null | undefined): string {
  return typeof value === "number" && !Number.isNaN(value) ? String(value) : "—";
}

export function proposalStatusMeta(status: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch (status) {
    case "approved":
    case "promoted":
      return { label: status, variant: "default" };
    case "rejected":
    case "rolled_back":
      return { label: status.replace("_", " "), variant: "destructive" };
    case "evaluated":
      return { label: "evaluated", variant: "secondary" };
    default:
      return { label: status || "pending", variant: "outline" };
  }
}

export function outcomeMeta(outcome: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (outcome) {
    case "accepted":
      return { label: "accepted", variant: "default", Icon: CheckCircle2 };
    case "false_positive":
      return { label: "false positive", variant: "destructive", Icon: AlertTriangle };
    case "missed_bug":
      return { label: "missed bug", variant: "destructive", Icon: Bug };
    case "reverted":
      return { label: "reverted", variant: "secondary", Icon: RotateCcw };
    case "rejected":
    default:
      return { label: outcome.replace("_", " ") || "rejected", variant: "outline", Icon: XCircle };
  }
}

export function benchmarkLabelMeta(label: string): {
  text: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch (label) {
    case "real_bug":
      return { text: "real bug", variant: "destructive" };
    case "false_alarm":
      return { text: "false alarm", variant: "secondary" };
    case "clean_change":
      return { text: "clean change", variant: "default" };
    default:
      return { text: label.replace("_", " "), variant: "outline" };
  }
}

export function memoryMeta(outcome: string): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (outcome) {
    case "worked":
      return { label: "worked", variant: "default", Icon: CheckCircle2 };
    case "rolled_back":
      return { label: "rolled back", variant: "destructive", Icon: RotateCcw };
    case "failed":
    default:
      return { label: outcome.replace("_", " ") || "failed", variant: "secondary", Icon: XCircle };
  }
}

export function normalizeExperiment(exp: RsiExperiment) {
  const before = exp.before ?? exp.baseline ?? {};
  const after = exp.after ?? exp.candidate ?? {};
  const precisionBefore = before.precision ?? exp.beforePrecision ?? null;
  const precisionAfter = after.precision ?? exp.afterPrecision ?? null;
  const recallBefore = before.recall ?? exp.beforeRecall ?? null;
  const recallAfter = after.recall ?? exp.afterRecall ?? null;
  const f1Before = before.f1 ?? exp.beforeF1 ?? null;
  const f1After = after.f1 ?? exp.afterF1 ?? null;
  const fpBefore = before.falsePositives ?? before.fp ?? exp.beforeFalsePositives ?? null;
  const fpAfter = after.falsePositives ?? after.fp ?? exp.afterFalsePositives ?? null;
  const safetyPass = exp.safetyPass ?? exp.safetyPassed ?? true;
  const eligible = exp.promotionEligible ?? exp.eligible ?? false;
  const verdictText = exp.verdict || (eligible ? "Eligible for promotion" : "Not eligible");
  return {
    precisionBefore,
    precisionAfter,
    recallBefore,
    recallAfter,
    f1Before,
    f1After,
    fpBefore,
    fpAfter,
    safetyPass,
    eligible,
    verdictText,
  };
}
