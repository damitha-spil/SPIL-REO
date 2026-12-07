import * as React from "react";
import { CheckCircle2, MessageSquare, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { actionStatusVariant, safeAgo } from "./types";
import type { LivePageAction } from "./types";

export function ActionItemCard({
  action,
  pageTitle,
  busy,
  onSendToChat,
  onAck,
  onFail,
}: {
  action: LivePageAction;
  pageTitle: string;
  busy: boolean;
  onSendToChat: (action: LivePageAction, resolvedPageTitle: string) => void;
  onAck: (action: LivePageAction) => void;
  onFail: (action: LivePageAction) => void;
}) {
  const isPending = action.status === "pending" || !action.status;
  const serializedData = React.useMemo(() => {
    try {
      return JSON.stringify(action.data ?? {}, null, 2);
    } catch {
      return String(action.data ?? "");
    }
  }, [action.data]);

  return (
    <Card size="sm">
      <CardContent className="grid gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge variant={actionStatusVariant(action.status)} className="capitalize">
              {action.status || "pending"}
            </Badge>
            <code className="bg-muted rounded px-1.5 py-0.5 font-mono text-xs font-medium">
              {action.action}
            </code>
            <Badge variant="outline" className="max-w-48 truncate text-xs">
              {pageTitle}
            </Badge>
            <span className="text-muted-foreground font-mono text-xs">{action.id}</span>
            {typeof action.stateRevision === "number" && (
              <span className="text-muted-foreground font-mono text-xs">rev {action.stateRevision}</span>
            )}
            {action.createdAt && (
              <span className="text-muted-foreground text-xs">{safeAgo(action.createdAt)}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={`Send to Chat for ${action.action} (${action.id})`}
              onClick={() => onSendToChat(action, pageTitle)}
            >
              <MessageSquare className="size-3.5" aria-hidden="true" />
              <span>Send to Chat</span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!isPending || busy}
              aria-label={`Ack ${action.action} (${action.id})`}
              onClick={() => onAck(action)}
            >
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              <span>Ack</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={!isPending || busy}
              aria-label={`Fail ${action.action} (${action.id})`}
              onClick={() => onFail(action)}
            >
              <XCircle className="size-3.5" aria-hidden="true" />
              <span>Fail</span>
            </Button>
          </div>
        </div>

        {(action.fault || action.note) && (
          <p className="text-destructive text-xs break-words">
            {action.fault || action.note}
          </p>
        )}

        <pre className="bg-muted max-h-32 overflow-auto rounded-lg border p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
          {serializedData}
        </pre>
      </CardContent>
    </Card>
  );
}
