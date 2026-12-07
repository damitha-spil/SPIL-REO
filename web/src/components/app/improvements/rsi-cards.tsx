import type * as React from "react";
import { CheckCircle2, FlaskConical, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { formatCount, formatScorePct, normalizeExperiment, safeAgo } from "./types";
import type { RsiExperiment } from "./types";

export function KpiTile({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Card size="sm" className="min-w-0">
      <CardHeader className="pb-1">
        <div className="text-muted-foreground flex items-center justify-between gap-2 text-xs font-medium tracking-wide uppercase">
          <span className="truncate">{label}</span>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
        </div>
      </CardHeader>
      <CardContent className="grid gap-1">
        <div className="text-2xl font-bold tracking-tight tabular-nums">{value}</div>
        {hint && <p className="text-muted-foreground truncate text-xs">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export function ExperimentScoreStrip({ experiment }: { experiment: RsiExperiment }) {
  const m = normalizeExperiment(experiment);
  return (
    <div className="bg-muted/30 grid gap-2.5 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <FlaskConical className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="font-medium">Experiment evaluation</span>
          {experiment.split && (
            <Badge variant="outline" className="text-[11px]">
              {experiment.split}
            </Badge>
          )}
          {experiment.createdAt && (
            <span className="text-muted-foreground">{safeAgo(experiment.createdAt)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={m.safetyPass ? "secondary" : "destructive"} className="gap-1">
            {m.safetyPass ? (
              <ShieldCheck className="size-3" aria-hidden="true" />
            ) : (
              <ShieldAlert className="size-3" aria-hidden="true" />
            )}
            <span>{m.safetyPass ? "Safety Pass" : "Safety Fail"}</span>
          </Badge>
          <Badge variant={m.eligible ? "default" : "outline"} className="gap-1">
            {m.eligible ? (
              <CheckCircle2 className="size-3" aria-hidden="true" />
            ) : (
              <XCircle className="size-3" aria-hidden="true" />
            )}
            <span>{m.verdictText}</span>
          </Badge>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">Precision</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatScorePct(m.precisionBefore)} → {formatScorePct(m.precisionAfter)}
          </div>
        </div>
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">Recall</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatScorePct(m.recallBefore)} → {formatScorePct(m.recallAfter)}
          </div>
        </div>
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">F1 Score</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatScorePct(m.f1Before)} → {formatScorePct(m.f1After)}
          </div>
        </div>
        <div className="bg-background rounded-lg border px-2.5 py-2 text-xs">
          <div className="text-muted-foreground">False Positives</div>
          <div className="mt-0.5 font-mono font-semibold tabular-nums">
            {formatCount(m.fpBefore)} → {formatCount(m.fpAfter)}
          </div>
        </div>
      </div>

      {(experiment.reason || experiment.safetyNotes) && (
        <p className="text-muted-foreground text-xs break-words">
          {experiment.reason || experiment.safetyNotes}
        </p>
      )}
    </div>
  );
}
