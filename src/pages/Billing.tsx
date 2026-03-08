import { useTenant } from "@/contexts/TenantContext";
import { PLANS } from "@/types/tenant";
import { Check, CreditCard, FileText, ArrowUpRight } from "lucide-react";

const UsageBar = ({ label, used, max, unit }: { label: string; used: number; max: number; unit?: string }) => {
  const pct = max <= 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
  const isHigh = pct >= 85;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm text-foreground">{label}</span>
        <span className="text-xs text-muted-foreground">
          {used.toLocaleString()}{unit || ""} / {max <= 0 ? "∞" : max.toLocaleString()}{unit || ""}
        </span>
      </div>
      <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-700 ${isHigh ? "bg-warning" : "bg-primary"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
};

const mockInvoices = [
  { id: "INV-2025-02", date: "Feb 1, 2025", amount: "$1,999.00", status: "Paid" },
  { id: "INV-2025-01", date: "Jan 1, 2025", amount: "$1,999.00", status: "Paid" },
  { id: "INV-2024-12", date: "Dec 1, 2024", amount: "$1,999.00", status: "Paid" },
  { id: "INV-2024-11", date: "Nov 1, 2024", amount: "$799.00", status: "Paid" },
];

const Billing = () => {
  const { currentTenant, usagePercent } = useTenant();
  if (!currentTenant) return null;
  const currentPlan = PLANS.find((p) => p.key === currentTenant.plan) || PLANS[0];
  // Usage data — derive from plan limits (actual counts fetched separately if needed)
  const u = {
    camerasUsed: 0, camerasMax: currentPlan.cameras,
    enrollmentsUsed: 0, enrollmentsMax: currentPlan.enrollments,
    eventsToday: 0, eventsMaxDaily: currentPlan.eventsDaily,
    retentionDays: currentPlan.retentionDays,
    storageMB: 0, storageMaxMB: currentPlan.storageMB,
  };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">Billing</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">Manage your subscription and usage</p>
      </div>

      {/* Current Plan */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="glass-card rounded p-6 lg:col-span-2 opacity-0 animate-fade-in space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground tracking-widest uppercase">Current Plan</p>
              <p className="text-2xl font-display text-foreground mt-1">{currentPlan?.name}</p>
            </div>
            <div className="text-right">
              <p className="text-3xl font-display text-foreground">
                {currentPlan && currentPlan.price > 0 ? `$${currentPlan.price}` : "Custom"}
              </p>
              {currentPlan && currentPlan.price > 0 && <p className="text-xs text-muted-foreground">per month</p>}
            </div>
          </div>
          <div className="space-y-4">
            <UsageBar label="Cameras" used={u.camerasUsed} max={u.camerasMax} />
            <UsageBar label="Enrolled Identities" used={u.enrollmentsUsed} max={u.enrollmentsMax} />
            <UsageBar label="Events Today" used={u.eventsToday} max={u.eventsMaxDaily} />
            <UsageBar label="Storage" used={u.storageMB} max={u.storageMaxMB} unit=" MB" />
          </div>
          <p className="text-xs text-muted-foreground">Retention: {u.retentionDays} days</p>
        </div>

        {/* Payment Method */}
        <div className="glass-card rounded p-6 opacity-0 animate-fade-in space-y-4" style={{ animationDelay: "100ms" }}>
          <p className="text-xs text-muted-foreground tracking-widest uppercase">Payment Method</p>
          <div className="flex items-center gap-3">
            <CreditCard className="w-5 h-5 text-muted-foreground" strokeWidth={1.5} />
            <div>
              <p className="text-sm text-foreground">•••• •••• •••• 4242</p>
              <p className="text-xs text-muted-foreground">Expires 12/26</p>
            </div>
          </div>
          <button className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors border border-border rounded px-3 py-2 mt-2">
            Update Payment
          </button>
          <div className="border-t border-border pt-4 mt-4 space-y-2">
            <button className="text-sm text-primary hover:opacity-80 transition-opacity flex items-center gap-1">
              Upgrade Plan <ArrowUpRight className="w-3 h-3" />
            </button>
            <button className="text-sm text-destructive hover:opacity-80 transition-opacity">
              Cancel Subscription
            </button>
          </div>
        </div>
      </div>

      {/* Plans comparison */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-6">Available Plans</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {PLANS.map((plan, i) => {
            const isCurrent = plan.key === currentTenant.plan;
            return (
              <div
                key={plan.key}
                className={`glass-card rounded p-5 space-y-4 opacity-0 animate-fade-in ${isCurrent ? "border-primary" : ""}`}
                style={{ animationDelay: `${200 + i * 80}ms` }}
              >
                <div>
                  <p className="font-display text-lg text-foreground">{plan.name}</p>
                  <p className="text-2xl font-display text-foreground mt-1">
                    {plan.price === -1 ? "Custom" : `$${plan.price}`}
                    {plan.price > 0 && <span className="text-xs text-muted-foreground">/mo</span>}
                  </p>
                </div>
                <ul className="space-y-1.5">
                  {plan.features.map((f) => (
                    <li key={f} className="text-xs text-muted-foreground flex items-center gap-1.5">
                      <Check className="w-3 h-3 text-primary flex-shrink-0" strokeWidth={1.5} />{f}
                    </li>
                  ))}
                </ul>
                <p className="text-[10px] text-muted-foreground border-t border-border/50 pt-3">
                  {plan.cameras === -1 ? "∞" : plan.cameras} cameras · {plan.enrollments === -1 ? "∞" : plan.enrollments.toLocaleString()} IDs · {plan.retentionDays === -1 ? "Custom" : `${plan.retentionDays}d`} retention
                </p>
                <button
                  className={`w-full py-2 text-sm rounded transition-all ${
                    isCurrent
                      ? "border border-primary text-primary cursor-default"
                      : "bg-primary text-primary-foreground hover:opacity-90"
                  }`}
                  disabled={isCurrent}
                >
                  {isCurrent ? "Current" : plan.price === -1 ? "Contact Sales" : "Upgrade"}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Invoices */}
      <div>
        <h2 className="text-2xl font-display text-foreground mb-6">Invoices</h2>
        <div className="glass-card rounded overflow-hidden opacity-0 animate-fade-in" style={{ animationDelay: "400ms" }}>
          {mockInvoices.map((inv) => (
            <div key={inv.id} className="flex items-center justify-between px-6 py-4 border-b border-border/30 last:border-0 hover:bg-accent/20 transition-colors">
              <div className="flex items-center gap-4">
                <FileText className="w-4 h-4 text-muted-foreground" strokeWidth={1.5} />
                <div>
                  <p className="text-sm text-foreground">{inv.id}</p>
                  <p className="text-xs text-muted-foreground">{inv.date}</p>
                </div>
              </div>
              <div className="flex items-center gap-6">
                <span className="text-sm text-foreground">{inv.amount}</span>
                <span className="text-xs text-success">{inv.status}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Billing;
