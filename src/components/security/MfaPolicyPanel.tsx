/** Settings → Security: who of the company needs a second step at sign-in. */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { SettingsPanel } from "@/components/settings/controls";
import { useAuth } from "@/contexts/AuthContext";
import { isOfflineMode } from "@/lib/offlineMode";
import { message, useSaveMfaPolicy, useSignInSecurity, type MfaPolicy } from "./data";
import { passedSecondStep } from "./session";
import { useSecurityText } from "./strings";

const POLICIES: MfaPolicy[] = ["optional", "admins", "everyone"];
const GRACE = [0, 7, 14, 30];

export function MfaPolicyPanel() {
  const { text, locale } = useSecurityText();
  const { hasPermission, session } = useAuth();
  const { data, error } = useSignInSecurity(hasPermission("manage_security"));
  const save = useSaveMfaPolicy();
  const [policy, setPolicy] = useState<MfaPolicy>("optional");
  const [days, setDays] = useState(7);
  useEffect(() => { if (data) setPolicy(data.policy); }, [data]);
  if (isOfflineMode) return null;
  const link = <Link to="/account/security" className="font-semibold text-primary hover:underline">{text("mine.link")}</Link>;
  if (!hasPermission("manage_security")) return <SettingsPanel title={text("policy.title")}><p className="px-6 py-4 text-sm">{link}</p></SettingsPanel>;

  const ready = passedSecondStep(session);
  const missing = data?.members.filter((m) => m.required && !m.enrolled).length ?? 0;
  const changed = !!data && policy !== data.policy;
  return (
    <SettingsPanel title={text("policy.title")}>
      <div className="space-y-4 px-6 py-4" data-testid="mfa-policy">
        {error && <p role="alert" className="text-sm text-destructive">{text("loadError", { error: message(error) })}</p>}
        {data && (
          <>
            <p className="text-sm text-muted-foreground">
              {text("policy.count", { n: data.members.filter((m) => m.enrolled).length, total: data.members.length })}
              {data.policy !== "optional" && data.from && ` ${text("policy.from", { date: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(data.from)) })}`}
              {missing > 0 && ` ${text("policy.missing", { n: missing })}`}
            </p>
            <div role="radiogroup" aria-label={text("policy.title")} className="space-y-2">
              {POLICIES.map((p) => (
                <label key={p} className="flex items-center gap-3 text-base text-foreground">
                  <input type="radio" name="mfa-policy" checked={policy === p} disabled={p !== "optional" && !ready} onChange={() => setPolicy(p)} className="h-4 w-4 accent-primary disabled:opacity-50" />
                  {text(`policy.${p}`)}
                </label>
              ))}
            </div>
            {!ready && <p className="text-sm text-muted-foreground">{text("policy.first")}</p>}
            {changed && (
              <div className="flex flex-wrap items-end gap-3">
                {policy !== "optional" && (
                  <label className="text-sm text-foreground">{text("policy.when")}
                    <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="ms-2 h-10 rounded border border-border bg-card px-3 text-sm">
                      {GRACE.map((d) => <option key={d} value={d}>{d ? text("policy.days", { n: d }) : text("policy.now")}</option>)}
                    </select>
                  </label>
                )}
                <button type="button" disabled={save.isPending} className="h-10 rounded bg-primary px-4 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  onClick={() => save.mutate({ policy, days: policy === "optional" ? 0 : days }, {
                    onSuccess: () => toast.success(text("policy.saved")), onError: (e) => toast.error(text("failed", { error: message(e) })),
                  })}>{text("policy.save")}</button>
              </div>
            )}
          </>
        )}
        <p className="text-sm">{link}</p>
      </div>
    </SettingsPanel>
  );
}
