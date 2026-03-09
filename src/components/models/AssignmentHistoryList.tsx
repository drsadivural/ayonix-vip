import { memo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { formatDistanceToNow } from "date-fns";
import { History, User, Sparkles, Hand } from "lucide-react";

interface AssignmentHistoryListProps {
  history: Array<{
    id: string;
    task_type: string;
    model_id: string;
    assignment_source: string;
    override_flag: boolean;
    override_reason: string | null;
    notes: string | null;
    assigned_at: string;
    active: boolean;
    model?: {
      model_name: string;
      model_work_type: string;
    };
  }>;
}

const sourceIcons: Record<string, any> = {
  manual: Hand,
  llm_recommended: Sparkles,
  llm_auto_assigned: Sparkles,
  global_default: User,
};

const sourceLabels: Record<string, string> = {
  manual: "Manual Assignment",
  llm_recommended: "LLM Recommended",
  llm_auto_assigned: "LLM Auto-Assigned",
  global_default: "Global Default",
};

const AssignmentHistoryList = memo(({ history }: AssignmentHistoryListProps) => {
  if (history.length === 0) {
    return (
      <Card className="p-6 border-dashed">
        <div className="text-center text-muted-foreground">
          <History className="w-12 h-12 mx-auto mb-2 opacity-50" />
          <p className="text-sm">No assignment history</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-6">
      <h3 className="font-medium mb-4 flex items-center gap-2">
        <History className="w-4 h-4" />
        Assignment History
      </h3>

      <div className="space-y-3">
        {history.map((item) => {
          const SourceIcon = sourceIcons[item.assignment_source] || User;
          const isActive = item.active;

          return (
            <div
              key={item.id}
              className={`border rounded p-3 ${isActive ? "border-primary/50 bg-primary/5" : "border-border"}`}
            >
              <div className="flex items-start justify-between mb-2">
                <div className="flex items-center gap-2">
                  <SourceIcon className="w-4 h-4 text-muted-foreground" />
                  <span className="text-sm font-medium">
                    {item.model?.model_name || "Unknown Model"}
                  </span>
                  <Badge variant="outline" className="text-xs">
                    {item.model?.model_work_type?.toUpperCase() || item.task_type}
                  </Badge>
                </div>
                <div className="flex items-center gap-2">
                  {isActive && <Badge className="text-xs">Active</Badge>}
                  <span className="text-xs text-muted-foreground">
                    {formatDistanceToNow(new Date(item.assigned_at), { addSuffix: true })}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>{sourceLabels[item.assignment_source] || item.assignment_source}</span>
                {item.override_flag && (
                  <Badge variant="destructive" className="text-xs">
                    Override
                  </Badge>
                )}
              </div>

              {item.override_reason && (
                <p className="text-xs text-muted-foreground mt-2 italic">
                  Override reason: {item.override_reason}
                </p>
              )}

              {item.notes && !item.override_reason && (
                <p className="text-xs text-muted-foreground mt-2">
                  {item.notes}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
});

AssignmentHistoryList.displayName = "AssignmentHistoryList";

export default AssignmentHistoryList;
