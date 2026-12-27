/**
 * Alert rules: what follows when something happens. The rules themselves
 * (written, tested against the past, switched on and off), the channels they
 * send to, and a log of what fired and what was delivered.
 *
 * The database's side is supabase/migrations/20270101100000_alert_rules.sql
 * and 20270102100000_notify_dispatch.sql. The tab is in the address, so a
 * link and the browser's Back bring it back.
 */
import { useSearchParams } from "react-router-dom";
import { ModuleGate } from "@/components/ModuleGate";
import { ChannelsTab } from "@/components/alert-rules/ChannelsTab";
import { DeliveryTab } from "@/components/alert-rules/DeliveryTab";
import { RulesTab } from "@/components/alert-rules/RulesTab";
import { useRulesCheck } from "@/components/alert-rules/data";
import { useRulesText } from "@/components/alert-rules/strings";
import { cn } from "@/lib/utils";

const TABS = ["rules", "channels", "delivery"] as const;
type Tab = (typeof TABS)[number];

export default function AlertRulesPage() {
  return (
    <ModuleGate module="alert_rules" permission="manage_alert_rules">
      <AlertRulesView />
    </ModuleGate>
  );
}

function AlertRulesView() {
  useRulesCheck();
  const text = useRulesText();
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(asked ?? "") ? (asked as Tab) : "rules";
  const open = (next: Tab) =>
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === "rules") p.delete("tab");
      else p.set("tab", next);
      return p;
    });

  return (
    <div className="mx-auto max-w-[1400px] space-y-6 pb-4" data-testid="alert-rules-page">
      <header className="min-w-0">
        <h1 className="text-4xl font-display tracking-wide text-foreground">{text("title")}</h1>
        <p className="mt-2 text-sm tracking-wide text-muted-foreground">{text("subtitle")}</p>
      </header>

      <div role="tablist" aria-label={text("title")} className="flex flex-wrap gap-1 rounded-xl border border-border bg-card p-1">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`alert-rules-tab-${t}`}
            aria-selected={tab === t}
            aria-controls="alert-rules-panel"
            data-testid={`alert-rules-tab-${t}`}
            onClick={() => open(t)}
            className={cn(
              "min-h-10 flex-auto whitespace-nowrap rounded border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === t ? "border-primary bg-primary/10 font-semibold text-primary" : "border-transparent text-foreground hover:bg-accent/50",
            )}
          >
            {text(`tab.${t}`)}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="alert-rules-panel" aria-labelledby={`alert-rules-tab-${tab}`}>
        {tab === "rules" && <RulesTab onOpenChannels={() => open("channels")} />}
        {tab === "channels" && <ChannelsTab />}
        {tab === "delivery" && <DeliveryTab />}
      </div>
    </div>
  );
}
