import { Lock } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth, type Permission } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { useModules, type ModuleKey } from "@/hooks/useModules";

/**
 * Shows a page only to someone whose role allows it and whose company's
 * licence includes it, and otherwise says which of the two is missing. The
 * server enforces both regardless; this keeps a person from working on a
 * page that would refuse them at the last step.
 */
export function ModuleGate({ module, permission, children }: { module?: ModuleKey; permission?: Permission; children: React.ReactNode }) {
  const { hasPermission } = useAuth();
  const { hasModule, entitlements } = useModules();
  const { t } = useI18n();

  if (permission && !hasPermission(permission)) {
    return <Notice title={t("gate.roleTitle")} body={t("gate.roleBody")} />;
  }
  if (module && !hasModule(module)) {
    return (
      <Notice
        title={t("gate.moduleTitle")}
        body={t("gate.moduleBody").replace("{edition}", entitlements?.edition ?? "—")}
        action={hasPermission("manage_license") ? <Link to="/license" className="text-xs text-primary underline">{t("gate.openLicence")}</Link> : null}
      />
    );
  }
  return <>{children}</>;
}

function Notice({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border border-border bg-card p-8 text-center" role="status">
      <Lock className="mx-auto mb-3 h-6 w-6 text-muted-foreground" strokeWidth={1.5} />
      <h1 className="text-sm font-medium text-foreground">{title}</h1>
      <p className="mt-2 text-xs text-muted-foreground">{body}</p>
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
