/**
 * "Create incident" on an alert (src/components/alerts/AlertDetail.tsx): for
 * someone who may manage incidents, opens an incident from the alert, with
 * the recognition event behind it so that its match can be verified there,
 * and offers the way to it.
 */
import { useNavigate } from "react-router-dom";
import { toast } from "@/components/ui/sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useIncidentCreate, type IncidentPriority } from "./data";
import { PRIORITIES } from "./present";
import { useIncidentsText } from "./strings";

export interface AlertForIncident {
  id: string;
  tenant_id: string;
  severity: string;
  event_id: string | null;
}

export function useCreateIncidentFromAlert() {
  const text = useIncidentsText();
  const auth = useAuth();
  const navigate = useNavigate();
  const create = useIncidentCreate();
  const allowed = !!auth.hasPermission?.("manage_incidents");

  const run = (alert: AlertForIncident, title: string) =>
    create.mutate(
      {
        tenantId: alert.tenant_id,
        title,
        priority: (PRIORITIES as readonly string[]).includes(alert.severity) ? (alert.severity as IncidentPriority) : "medium",
        alertIds: [alert.id],
        eventIds: alert.event_id ? [alert.event_id] : undefined,
        source: "alert",
      },
      {
        onSuccess: (incident) => {
          const to = `/incidents?incident=${incident.id}`;
          toast.success(text("created", { number: incident.number }), {
            action: { label: text("viewIncident"), onClick: () => navigate(to) },
          });
        },
        onError: (e) => toast.error(text("actionFailed", { error: e instanceof Error ? e.message : String(e) })),
      },
    );

  return { allowed, run, pending: create.isPending, label: text("createFromAlert") };
}
