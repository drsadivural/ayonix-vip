import { useState, useEffect, useCallback } from "react";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { listPlans, getSubscription, getUsage, startTrial, changePlan, cancelSubscription } from "@/hooks/useBillingApi";
import { Check, CreditCard, AlertTriangle, Crown, Zap, Building2, Rocket, Star, ArrowUpRight, X } from "lucide-react";
import { toast } from "sonner";

interface BillingPlan {
  id: string;
  code: string;
  name: string;
  price_monthly: number | null;
  billing_type: string;
  camera_limit: number | null;
  identity_limit: number | null;
  daily_event_limit: number | null;
  storage_limit_mb: number | null;
  tools_limit: number | null;
  retention_days: number | null;
  valid_days_max: number | null;
  features: Record<string, boolean>;
}

interface Subscription {
  id: string;
  status: string;
  trial_start_at: string | null;
  trial_end_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  cancelled_at: string | null;
  billing_plans: BillingPlan;
}

interface Usage {
  cameras: number;
  identities: number;
  daily_events: number;
  storage_mb: number;
  tools_enabled: number;
}

const PLAN_ICONS: Record<string, React.ReactNode> = {
  trial: <Zap className="w-5 h-5" strokeWidth={1.5} />,
  starter: <Star className="w-5 h-5" strokeWidth={1.5} />,
  pro: <Rocket className="w-5 h-5" strokeWidth={1.5} />,
  business: <Building2 className="w-5 h-5" strokeWidth={1.5} />,
  enterprise: <Crown className="w-5 h-5" strokeWidth={1.5} />,
};

const PLAN_ORDER = ["trial", "starter", "pro", "business", "enterprise"];

const UsageBar = ({ label, used, max, unit }: { label: string; used: number; max: number | null; unit?: string }) => {
  const unlimited = max === null;
  const pct = unlimited ? 0 : max <= 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
  const isHigh = pct >= 85;
  const isOver = pct >= 100;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm text-foreground">{label}</span>
        <span className={`text-xs ${isOver ? "text-destructive font-medium" : "text-muted-foreground"}`}>
          {used.toLocaleString()}{unit || ""} / {unlimited ? "∞" : max!.toLocaleString()}{unit || ""}
        </span>
      </div>
      <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-700 ${isOver ? "bg-destructive" : isHigh ? "bg-warning" : "bg-primary"}`}
          style={{ width: unlimited ? "0%" : `${pct}%` }}
        />
      </div>
    </div>
  );
};

const FeatureRow = ({ label, included }: { label: string; included: boolean }) => (
  <li className="text-xs text-muted-foreground flex items-center gap-1.5">
    {included
      ? <Check className="w-3 h-3 text-primary flex-shrink-0" strokeWidth={1.5} />
      : <X className="w-3 h-3 text-muted-foreground/40 flex-shrink-0" strokeWidth={1.5} />}
    {label}
  </li>
);

const Billing = () => {
  const { currentTenant } = useTenant();
  const { hasPermission } = useAuth();
  const { t } = useI18n();
  const canManage = hasPermission("manage_billing");

  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  const fetchAll = useCallback(async () => {
    if (!currentTenant) return;
    setLoading(true);
    try {
      const [plansRes, subRes, usageRes] = await Promise.all([
        listPlans(),
        getSubscription(),
        getUsage(),
      ]);
      setPlans((plansRes.plans || []).sort((a: BillingPlan, b: BillingPlan) =>
        PLAN_ORDER.indexOf(a.code) - PLAN_ORDER.indexOf(b.code)));
      setSubscription(subRes.subscription || null);
      setUsage(usageRes.usage || null);
    } catch (err: any) {
      console.error("Billing fetch error:", err);
    }
    setLoading(false);
  }, [currentTenant]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  if (!currentTenant) return null;

  const currentPlan = subscription?.billing_plans;
  const currentCode = currentPlan?.code || "none";
  const isTrialing = subscription?.status === "trialing";
  const isCancelled = subscription?.status === "cancelled";

  // Trial days remaining
  let trialDaysLeft = 0;
  if (isTrialing && subscription?.trial_end_at) {
    trialDaysLeft = Math.max(0, Math.ceil((new Date(subscription.trial_end_at).getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
  }

  const handleStartTrial = async () => {
    setActionLoading("trial");
    try {
      await startTrial();
      toast.success(t("billing.trialStarted"));
      await fetchAll();
    } catch (err: any) {
      toast.error(err.message);
    }
    setActionLoading(null);
  };

  const handleChangePlan = async (code: string) => {
    if (code === "enterprise") return;
    setActionLoading(code);
    try {
      await changePlan(code);
      toast.success(t("billing.planChanged"));
      await fetchAll();
    } catch (err: any) {
      toast.error(err.message);
    }
    setActionLoading(null);
  };

  const handleCancel = async () => {
    if (!confirm(t("billing.confirmCancel"))) return;
    setActionLoading("cancel");
    try {
      await cancelSubscription();
      toast.success(t("billing.subscriptionCancelled"));
      await fetchAll();
    } catch (err: any) {
      toast.error(err.message);
    }
    setActionLoading(null);
  };

  const featureLabels: Record<string, string> = {
    basic_detection: t("billing.feat.basicDetection"),
    basic_matching: t("billing.feat.basicMatching"),
    email_alerts: t("billing.feat.emailAlerts"),
    advanced_matching: t("billing.feat.advancedMatching"),
    webhooks: t("billing.feat.webhooks"),
    priority_support: t("billing.feat.prioritySupport"),
    voice_control: t("billing.feat.voiceControl"),
    agentic_ai: t("billing.feat.agenticAi"),
    events_by_llm: t("billing.feat.eventsByLlm"),
    onprem_database: t("billing.feat.onpremDb"),
  };

  return (
    <div className="space-y-10">
      <div>
        <h1 className="text-4xl font-display tracking-wide text-foreground">{t("billing.title")}</h1>
        <p className="text-muted-foreground text-sm mt-2 tracking-wide">{t("billing.subtitle")}</p>
      </div>

      {/* Warnings */}
      {isTrialing && trialDaysLeft <= 3 && (
        <div className="flex items-center gap-3 p-4 rounded border border-warning/30 bg-warning/5">
          <AlertTriangle className="w-5 h-5 text-warning flex-shrink-0" strokeWidth={1.5} />
          <p className="text-sm text-foreground">{t("billing.trialEndingSoon").replace("{days}", String(trialDaysLeft))}</p>
        </div>
      )}
      {isCancelled && (
        <div className="flex items-center gap-3 p-4 rounded border border-destructive/30 bg-destructive/5">
          <AlertTriangle className="w-5 h-5 text-destructive flex-shrink-0" strokeWidth={1.5} />
          <p className="text-sm text-foreground">{t("billing.subscriptionCancelledNotice")}</p>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {[1, 2, 3].map(i => <div key={i} className="glass-card rounded p-6 h-48 animate-pulse" />)}
        </div>
      ) : (
        <>
          {/* Current Plan + Usage */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="glass-card rounded p-6 lg:col-span-2 opacity-0 animate-fade-in space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground tracking-widest uppercase">{t("billing.currentPlan")}</p>
                  <div className="flex items-center gap-2 mt-1">
                    {PLAN_ICONS[currentCode]}
                    <p className="text-2xl font-display text-foreground">{currentPlan?.name || t("billing.noPlan")}</p>
                    {isTrialing && <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded">{t("billing.trial")}</span>}
                  </div>
                </div>
                <div className="text-end">
                  {currentPlan ? (
                    <>
                      <p className="text-3xl font-display text-foreground">
                        {currentPlan.price_monthly !== null ? `$${currentPlan.price_monthly}` : t("billing.custom")}
                      </p>
                      {currentPlan.price_monthly !== null && currentPlan.price_monthly > 0 && (
                        <p className="text-xs text-muted-foreground">{t("billing.perMonth")}</p>
                      )}
                    </>
                  ) : (
                    <p className="text-lg text-muted-foreground">{t("billing.free")}</p>
                  )}
                </div>
              </div>

              {/* Dates */}
              <div className="flex flex-wrap gap-6 text-xs text-muted-foreground">
                {subscription?.current_period_start && (
                  <span>{t("billing.periodStart")}: {new Date(subscription.current_period_start).toLocaleDateString()}</span>
                )}
                {subscription?.current_period_end && (
                  <span>{t("billing.periodEnd")}: {new Date(subscription.current_period_end).toLocaleDateString()}</span>
                )}
                {isTrialing && subscription?.trial_end_at && (
                  <span className="text-warning">{t("billing.trialEnds")}: {new Date(subscription.trial_end_at).toLocaleDateString()} ({trialDaysLeft} {t("billing.daysLeft")})</span>
                )}
              </div>

              {/* Usage Bars */}
              {usage && currentPlan && (
                <div className="space-y-4">
                  <UsageBar label={t("billing.cameras")} used={usage.cameras} max={currentPlan.camera_limit} />
                  <UsageBar label={t("billing.enrolledIdentities")} used={usage.identities} max={currentPlan.identity_limit} />
                  <UsageBar label={t("billing.eventsToday")} used={usage.daily_events} max={currentPlan.daily_event_limit} />
                  {currentPlan.storage_limit_mb !== null && (
                    <UsageBar label={t("billing.storage")} used={usage.storage_mb} max={currentPlan.storage_limit_mb} unit=" MB" />
                  )}
                  {currentPlan.tools_limit !== null && (
                    <UsageBar label={t("billing.tools")} used={usage.tools_enabled} max={currentPlan.tools_limit} />
                  )}
                </div>
              )}

              {currentPlan?.retention_days && (
                <p className="text-xs text-muted-foreground">{t("billing.retention")}: {currentPlan.retention_days} {t("billing.days")}</p>
              )}
            </div>

            {/* Actions */}
            <div className="glass-card rounded p-6 opacity-0 animate-fade-in space-y-4" style={{ animationDelay: "100ms" }}>
              <p className="text-xs text-muted-foreground tracking-widest uppercase">{t("billing.subscriptionActions")}</p>

              {!subscription && canManage && (
                <button
                  onClick={handleStartTrial}
                  disabled={!!actionLoading}
                  className="w-full py-2.5 text-sm rounded bg-primary text-primary-foreground hover:opacity-90 transition-all disabled:opacity-50"
                >
                  {actionLoading === "trial" ? t("common.loading") : t("billing.startTrial")}
                </button>
              )}

              {subscription && !isCancelled && canManage && (
                <>
                  <p className="text-xs text-muted-foreground">
                    {t("common.status")}: <span className="text-foreground capitalize">{subscription.status}</span>
                  </p>
                  <div className="border-t border-border pt-4 space-y-2">
                    <button
                      onClick={handleCancel}
                      disabled={!!actionLoading}
                      className="text-sm text-destructive hover:opacity-80 transition-opacity"
                    >
                      {actionLoading === "cancel" ? t("common.loading") : t("billing.cancelSubscription")}
                    </button>
                  </div>
                </>
              )}

              {isCancelled && canManage && (
                <p className="text-xs text-muted-foreground">{t("billing.resubscribeHint")}</p>
              )}

              {!canManage && (
                <p className="text-xs text-muted-foreground">{t("billing.contactAdmin")}</p>
              )}
            </div>
          </div>

          {/* Plan Cards */}
          <div>
            <h2 className="text-2xl font-display text-foreground mb-6">{t("billing.availablePlans")}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
              {plans.map((plan, i) => {
                const isCurrent = plan.code === currentCode;
                const currentIdx = PLAN_ORDER.indexOf(currentCode);
                const planIdx = PLAN_ORDER.indexOf(plan.code);
                const isUpgrade = planIdx > currentIdx;
                const isDowngrade = planIdx < currentIdx && currentIdx > 0;

                return (
                  <div
                    key={plan.code}
                    className={`glass-card rounded p-5 space-y-4 opacity-0 animate-fade-in flex flex-col ${isCurrent ? "border-primary ring-1 ring-primary/20" : ""}`}
                    style={{ animationDelay: `${200 + i * 80}ms` }}
                  >
                    <div className="flex items-center gap-2">
                      {PLAN_ICONS[plan.code]}
                      <div>
                        <p className="font-display text-lg text-foreground">{plan.name}</p>
                        {isCurrent && <span className="text-[10px] bg-primary/10 text-primary px-1.5 rounded">{t("billing.current")}</span>}
                      </div>
                    </div>
                    <p className="text-2xl font-display text-foreground">
                      {plan.price_monthly === null ? t("billing.custom") : plan.price_monthly === 0 ? t("billing.free") : `$${plan.price_monthly}`}
                      {plan.price_monthly !== null && plan.price_monthly > 0 && <span className="text-xs text-muted-foreground">/mo</span>}
                    </p>

                    {/* Limits */}
                    <div className="text-[10px] text-muted-foreground space-y-0.5 border-t border-border/50 pt-3">
                      <p>{plan.camera_limit === null ? "∞" : plan.camera_limit} {t("billing.cameras").toLowerCase()}</p>
                      <p>{plan.identity_limit === null ? "∞" : plan.identity_limit.toLocaleString()} {t("billing.identities")}</p>
                      <p>{plan.daily_event_limit === null ? "∞" : plan.daily_event_limit.toLocaleString()} {t("billing.dailyEvents")}</p>
                      {plan.storage_limit_mb !== null && <p>{plan.storage_limit_mb >= 1024 ? `${(plan.storage_limit_mb / 1024).toFixed(0)} GB` : `${plan.storage_limit_mb} MB`} {t("billing.storage").toLowerCase()}</p>}
                      {plan.tools_limit !== null && <p>{plan.tools_limit} {t("billing.tools").toLowerCase()}</p>}
                      {plan.retention_days && <p>{plan.retention_days}d {t("billing.retention").toLowerCase()}</p>}
                      {plan.valid_days_max && <p>{plan.valid_days_max}d {t("billing.maxValidity")}</p>}
                    </div>

                    {/* Features */}
                    <ul className="space-y-1 flex-1">
                      {Object.entries(featureLabels).map(([key, label]) => (
                        <FeatureRow key={key} label={label} included={!!plan.features?.[key]} />
                      ))}
                    </ul>

                    {/* CTA */}
                    {canManage ? (
                      <button
                        onClick={() => {
                          if (plan.code === "enterprise") {
                            window.open("mailto:sales@ayonix.com?subject=Enterprise Plan Inquiry", "_blank");
                          } else if (plan.code === "trial") {
                            handleStartTrial();
                          } else {
                            handleChangePlan(plan.code);
                          }
                        }}
                        disabled={isCurrent || !!actionLoading}
                        className={`w-full py-2 text-sm rounded transition-all ${
                          isCurrent
                            ? "border border-primary text-primary cursor-default"
                            : plan.code === "enterprise"
                            ? "border border-border text-foreground hover:border-primary hover:text-primary"
                            : isUpgrade
                            ? "bg-primary text-primary-foreground hover:opacity-90"
                            : "border border-border text-muted-foreground hover:text-foreground"
                        } disabled:opacity-50`}
                      >
                        {actionLoading === plan.code ? t("common.loading") :
                         isCurrent ? t("billing.current") :
                         plan.code === "enterprise" ? t("billing.contactSales") :
                         plan.code === "trial" ? t("billing.startTrial") :
                         isUpgrade ? t("billing.upgradePlan") :
                         t("billing.downgrade")}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default Billing;
