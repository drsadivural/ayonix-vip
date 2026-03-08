import { useState, useEffect, useCallback } from "react";
import { useTenant } from "@/contexts/TenantContext";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { listPlans, getSubscription, getUsage, startTrial, cancelSubscription } from "@/hooks/useBillingApi";
import { supabase } from "@/integrations/supabase/client";
import { Check, CreditCard, AlertTriangle, Crown, Zap, Building2, Rocket, Star, ArrowUpRight, X, Shield, Mail, Lock } from "lucide-react";
import { toast } from "sonner";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useSearchParams } from "react-router-dom";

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
  cancel_at_period_end: boolean;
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

const PAID_PLANS = ["starter", "pro", "business"];

const UsageBar = ({ label, used, max, unit, resetLabel }: { label: string; used: number; max: number | null; unit?: string; resetLabel?: string }) => {
  const unlimited = max === null;
  const pct = unlimited ? 0 : max <= 0 ? 0 : Math.min(100, Math.round((used / max) * 100));
  const isHigh = pct >= 85;
  const isOver = pct >= 100;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <div className="flex items-center gap-2">
          {isOver && <AlertTriangle className="w-3.5 h-3.5 text-destructive" />}
          {isHigh && !isOver && <AlertTriangle className="w-3.5 h-3.5 text-warning" />}
          <span className={`text-xs font-mono ${isOver ? "text-destructive font-semibold" : isHigh ? "text-warning" : "text-muted-foreground"}`}>
            {used.toLocaleString()}{unit || ""} / {unlimited ? "∞" : max!.toLocaleString()}{unit || ""}
          </span>
        </div>
      </div>
      <Progress value={unlimited ? 0 : pct} className="h-2" />
      {resetLabel && <p className="text-[10px] text-muted-foreground">{resetLabel}</p>}
      {isOver && <p className="text-[10px] text-destructive font-medium">Over limit — new actions may be blocked</p>}
      {isHigh && !isOver && <p className="text-[10px] text-warning">Approaching limit — consider upgrading</p>}
    </div>
  );
};

const FeatureRow = ({ label, included }: { label: string; included: boolean }) => (
  <li className="text-xs text-muted-foreground flex items-center gap-1.5 py-0.5">
    {included
      ? <Check className="w-3.5 h-3.5 text-primary flex-shrink-0" strokeWidth={2} />
      : <X className="w-3.5 h-3.5 text-muted-foreground/30 flex-shrink-0" strokeWidth={1.5} />}
    <span className={included ? "text-foreground" : ""}>{label}</span>
  </li>
);

// ===== Checkout Dialog =====
const CheckoutDialog = ({
  open,
  onOpenChange,
  plan,
  tenantName,
  t,
  featureLabels,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plan: BillingPlan | null;
  tenantName: string;
  t: (key: string) => string;
  featureLabels: Record<string, string>;
  onSuccess: () => void;
}) => {
  const [checkoutLoading, setCheckoutLoading] = useState(false);

  if (!plan) return null;

  const handleStripeCheckout = async () => {
    setCheckoutLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-checkout", {
        body: { plan_code: plan.code },
      });
      if (error) throw error;
      if (data?.url) {
        toast.info(t("billing.checkout.redirecting"));
        window.open(data.url, "_blank");
      } else {
        throw new Error("No checkout URL returned");
      }
    } catch (err: any) {
      console.error("Checkout error:", err);
      toast.error(err.message || t("billing.checkout.error"));
      setCheckoutLoading(false);
    }
  };

  const enabledFeatures = Object.entries(featureLabels).filter(([key]) => plan.features?.[key]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" onPointerDownOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="text-xl font-display">{t("billing.checkout.title")}</DialogTitle>
          <DialogDescription className="text-muted-foreground text-sm">
            {t("billing.checkout.monthlyBilling")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 mt-2">
          {/* Plan Summary */}
          <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                  {PLAN_ICONS[plan.code]}
                </div>
                <div>
                  <p className="font-display text-lg text-foreground">{plan.name}</p>
                  <p className="text-xs text-muted-foreground">{t("billing.checkout.selectedPlan")}</p>
                </div>
              </div>
              <div className="text-right">
                <p className="text-2xl font-display text-foreground">${plan.price_monthly}</p>
                <p className="text-[10px] text-muted-foreground">{t("billing.checkout.perMonth")}</p>
              </div>
            </div>

            <div className="border-t border-border/50 pt-2 space-y-1 text-xs text-muted-foreground">
              <div className="flex justify-between">
                <span>{t("billing.checkout.tenant")}</span>
                <span className="text-foreground font-medium">{tenantName}</span>
              </div>
              <div className="flex justify-between">
                <span>{t("billing.cameras")}</span>
                <span className="text-foreground">{plan.camera_limit === null ? "∞" : plan.camera_limit}</span>
              </div>
              <div className="flex justify-between">
                <span>Identities</span>
                <span className="text-foreground">{plan.identity_limit === null ? "∞" : plan.identity_limit.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span>Daily Events</span>
                <span className="text-foreground">{plan.daily_event_limit === null ? "∞" : plan.daily_event_limit.toLocaleString()}</span>
              </div>
            </div>

            {enabledFeatures.length > 0 && (
              <div className="border-t border-border/50 pt-2">
                <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-1">{t("billing.checkout.features")}</p>
                <ul className="space-y-0.5">
                  {enabledFeatures.map(([key, label]) => (
                    <li key={key} className="text-xs text-foreground flex items-center gap-1.5">
                      <Check className="w-3 h-3 text-primary" strokeWidth={2} />
                      {label}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Pay Button */}
          <button
            onClick={handleStripeCheckout}
            disabled={checkoutLoading}
            className="w-full py-3 text-sm rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-all disabled:opacity-50 font-medium flex items-center justify-center gap-2"
          >
            <CreditCard className="w-4 h-4" />
            {checkoutLoading ? t("billing.checkout.processing") : t("billing.checkout.payWithCard")}
          </button>

          {/* Security Notice */}
          <div className="flex items-start gap-2 p-3 rounded-lg bg-muted/50 border border-border/50">
            <Lock className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {t("billing.checkout.securePayment")}
            </p>
          </div>

          {/* Cancel */}
          <button
            onClick={() => onOpenChange(false)}
            disabled={checkoutLoading}
            className="w-full py-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            {t("billing.checkout.close")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

// ===== Main Billing Component =====
const Billing = () => {
  const { currentTenant } = useTenant();
  const { hasPermission } = useAuth();
  const { t } = useI18n();
  const canManage = hasPermission("manage_billing");
  const [searchParams, setSearchParams] = useSearchParams();

  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [checkoutPlan, setCheckoutPlan] = useState<BillingPlan | null>(null);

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

  // Handle checkout return
  useEffect(() => {
    const checkoutStatus = searchParams.get("checkout");
    if (checkoutStatus === "success") {
      toast.success(t("billing.checkout.success"));
      // Sync subscription from Stripe
      supabase.functions.invoke("check-subscription").then(() => {
        fetchAll();
      });
      setSearchParams({}, { replace: true });
    } else if (checkoutStatus === "cancelled") {
      toast.info(t("billing.checkout.cancelled"));
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, t, fetchAll]);

  // Periodic subscription sync (every 60s)
  useEffect(() => {
    const interval = setInterval(() => {
      supabase.functions.invoke("check-subscription").catch(() => {});
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  if (!currentTenant) return null;

  const currentPlan = subscription?.billing_plans;
  const currentCode = currentPlan?.code || "none";
  const isTrialing = subscription?.status === "trialing";
  const isActive = subscription?.status === "active";
  const isCancelled = subscription?.status === "cancelled";
  const isExpired = subscription?.status === "expired";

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

  const handlePlanClick = (plan: BillingPlan) => {
    if (plan.code === "enterprise") {
      window.open("mailto:sales@ayonix.com?subject=Enterprise Plan Inquiry", "_blank");
      return;
    }
    if (!subscription && plan.code === "trial") {
      handleStartTrial();
      return;
    }
    // For paid plans, open checkout dialog
    if (PAID_PLANS.includes(plan.code)) {
      setCheckoutPlan(plan);
    }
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

  const statusBadge = (status: string) => {
    const colors: Record<string, string> = {
      active: "bg-primary/10 text-primary",
      trialing: "bg-warning/10 text-warning",
      cancelled: "bg-destructive/10 text-destructive",
      expired: "bg-destructive/10 text-destructive",
      past_due: "bg-destructive/10 text-destructive",
    };
    return (
      <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full uppercase tracking-wider ${colors[status] || "bg-muted text-muted-foreground"}`}>
        {status}
      </span>
    );
  };

  return (
    <div className="space-y-8 max-w-[1400px]">
      {/* Checkout Dialog */}
      <CheckoutDialog
        open={!!checkoutPlan}
        onOpenChange={(open) => !open && setCheckoutPlan(null)}
        plan={checkoutPlan}
        tenantName={currentTenant.company_name}
        t={t}
        featureLabels={featureLabels}
        onSuccess={fetchAll}
      />

      {/* Header */}
      <div>
        <h1 className="text-3xl font-display tracking-wide text-foreground">{t("billing.title")}</h1>
        <p className="text-muted-foreground text-sm mt-1 tracking-wide">{t("billing.subtitle")}</p>
      </div>

      {/* Warning Banners */}
      {isTrialing && trialDaysLeft <= 3 && (
        <div className="flex items-center gap-3 p-4 rounded-lg border border-warning/30 bg-warning/5">
          <AlertTriangle className="w-5 h-5 text-warning flex-shrink-0" strokeWidth={1.5} />
          <div>
            <p className="text-sm font-medium text-foreground">{t("billing.trialEndingSoon").replace("{days}", String(trialDaysLeft))}</p>
            <p className="text-xs text-muted-foreground mt-0.5">Upgrade now to keep all your data and access.</p>
          </div>
        </div>
      )}
      {isCancelled && (
        <div className="flex items-center gap-3 p-4 rounded-lg border border-destructive/30 bg-destructive/5">
          <AlertTriangle className="w-5 h-5 text-destructive flex-shrink-0" strokeWidth={1.5} />
          <div>
            <p className="text-sm font-medium text-foreground">{t("billing.subscriptionCancelledNotice")}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{t("billing.resubscribeHint")}</p>
          </div>
        </div>
      )}
      {isExpired && (
        <div className="flex items-center gap-3 p-4 rounded-lg border border-destructive/30 bg-destructive/5">
          <AlertTriangle className="w-5 h-5 text-destructive flex-shrink-0" strokeWidth={1.5} />
          <div>
            <p className="text-sm font-medium text-foreground">Your plan has expired</p>
            <p className="text-xs text-muted-foreground mt-0.5">Select a plan below to restore access.</p>
          </div>
        </div>
      )}
      {usage && currentPlan && !isCancelled && !isExpired && (() => {
        const overLimits: string[] = [];
        if (currentPlan.camera_limit !== null && usage.cameras >= currentPlan.camera_limit) overLimits.push(t("billing.cameras"));
        if (currentPlan.identity_limit !== null && usage.identities >= currentPlan.identity_limit) overLimits.push(t("billing.enrolledIdentities"));
        if (currentPlan.daily_event_limit !== null && usage.daily_events >= currentPlan.daily_event_limit) overLimits.push(t("billing.eventsToday"));
        return overLimits.length > 0 ? (
          <div className="flex items-center gap-3 p-4 rounded-lg border border-warning/30 bg-warning/5">
            <AlertTriangle className="w-5 h-5 text-warning flex-shrink-0" strokeWidth={1.5} />
            <div>
              <p className="text-sm font-medium text-foreground">You've reached limits for: {overLimits.join(", ")}</p>
              <p className="text-xs text-muted-foreground mt-0.5">Upgrade your plan to continue adding resources.</p>
            </div>
          </div>
        ) : null;
      })()}

      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {[1, 2, 3].map(i => <div key={i} className="rounded-lg border border-border bg-card p-6 h-48 animate-pulse" />)}
        </div>
      ) : (
        <>
          {/* Current Plan Summary + Usage + Actions */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Current Plan Summary */}
            <div className="lg:col-span-4 rounded-lg border border-border bg-card p-6 space-y-5">
              <div>
                <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-3">{t("billing.currentPlan")}</p>
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                    {PLAN_ICONS[currentCode] || <CreditCard className="w-5 h-5" />}
                  </div>
                  <div>
                    <p className="text-xl font-display text-foreground">{currentPlan?.name || t("billing.noPlan")}</p>
                    {subscription && statusBadge(subscription.status)}
                  </div>
                </div>
              </div>

              <div className="space-y-2 text-xs text-muted-foreground border-t border-border pt-4">
                <div className="flex justify-between">
                  <span>Tenant</span>
                  <span className="text-foreground font-medium">{currentTenant.company_name}</span>
                </div>
                <div className="flex justify-between">
                  <span>Price</span>
                  <span className="text-foreground font-medium">
                    {currentPlan?.price_monthly === null ? t("billing.custom") :
                     currentPlan?.price_monthly === 0 ? t("billing.free") :
                     `$${currentPlan?.price_monthly}/mo`}
                  </span>
                </div>
                {subscription?.current_period_start && (
                  <div className="flex justify-between">
                    <span>{t("billing.periodStart")}</span>
                    <span className="text-foreground">{new Date(subscription.current_period_start).toLocaleDateString()}</span>
                  </div>
                )}
                {subscription?.current_period_end && (
                  <div className="flex justify-between">
                    <span>{t("billing.periodEnd")}</span>
                    <span className="text-foreground">{new Date(subscription.current_period_end).toLocaleDateString()}</span>
                  </div>
                )}
                {isTrialing && subscription?.trial_end_at && (
                  <div className="flex justify-between text-warning">
                    <span>{t("billing.trialEnds")}</span>
                    <span className="font-medium">{new Date(subscription.trial_end_at).toLocaleDateString()} ({trialDaysLeft}d)</span>
                  </div>
                )}
                {currentPlan?.retention_days && (
                  <div className="flex justify-between">
                    <span>{t("billing.retention")}</span>
                    <span className="text-foreground">{currentPlan.retention_days} {t("billing.days")}</span>
                  </div>
                )}
                {currentPlan?.valid_days_max && (
                  <div className="flex justify-between">
                    <span>{t("billing.maxValidity")}</span>
                    <span className="text-foreground">{currentPlan.valid_days_max} {t("billing.days")}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Usage Section */}
            <div className="lg:col-span-5 rounded-lg border border-border bg-card p-6 space-y-5">
              <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-1">Usage</p>
              {usage && currentPlan ? (
                <div className="space-y-5">
                  <UsageBar label={t("billing.cameras")} used={usage.cameras} max={currentPlan.camera_limit} />
                  <UsageBar label={t("billing.enrolledIdentities")} used={usage.identities} max={currentPlan.identity_limit} />
                  <UsageBar label={t("billing.eventsToday")} used={usage.daily_events} max={currentPlan.daily_event_limit} resetLabel="Resets daily at midnight UTC" />
                  {(currentPlan.storage_limit_mb !== null && currentPlan.storage_limit_mb > 0) && (
                    <UsageBar label={t("billing.storage")} used={usage.storage_mb} max={currentPlan.storage_limit_mb} unit=" MB" />
                  )}
                  {(currentPlan.tools_limit !== null && currentPlan.tools_limit > 0) && (
                    <UsageBar label={t("billing.tools")} used={usage.tools_enabled} max={currentPlan.tools_limit} />
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{!subscription ? "No active subscription" : t("common.loading")}</p>
              )}
            </div>

            {/* Actions */}
            <div className="lg:col-span-3 rounded-lg border border-border bg-card p-6 space-y-4">
              <p className="text-[10px] text-muted-foreground tracking-widest uppercase mb-1">{t("billing.subscriptionActions")}</p>

              {!subscription && canManage && (
                <button
                  onClick={handleStartTrial}
                  disabled={!!actionLoading}
                  className="w-full py-2.5 text-sm rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-all disabled:opacity-50 font-medium"
                >
                  {actionLoading === "trial" ? t("common.loading") : t("billing.startTrial")}
                </button>
              )}

              {subscription && !isCancelled && !isExpired && canManage && (
                <div className="space-y-3">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">{t("common.status")}</span>
                    <span className="text-foreground capitalize font-medium">{subscription.status}</span>
                  </div>
                  {subscription.cancelled_at && (
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">Cancelled at</span>
                      <span className="text-destructive">{new Date(subscription.cancelled_at).toLocaleDateString()}</span>
                    </div>
                  )}
                  <div className="border-t border-border pt-3">
                    <button
                      onClick={handleCancel}
                      disabled={!!actionLoading}
                      className="w-full py-2 text-sm text-destructive border border-destructive/20 rounded-lg hover:bg-destructive/5 transition-colors disabled:opacity-50"
                    >
                      {actionLoading === "cancel" ? t("common.loading") : t("billing.cancelSubscription")}
                    </button>
                  </div>
                </div>
              )}

              {(isCancelled || isExpired) && canManage && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">{t("billing.resubscribeHint")}</p>
                  <ArrowUpRight className="w-4 h-4 text-muted-foreground" />
                </div>
              )}

              {!canManage && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Shield className="w-4 h-4" />
                  <span>{t("billing.contactAdmin")}</span>
                </div>
              )}

              {/* Enterprise Contact */}
              <div className="border-t border-border pt-3 mt-2">
                <button
                  onClick={() => window.open("mailto:sales@ayonix.com?subject=Enterprise Plan Inquiry", "_blank")}
                  className="w-full py-2 text-xs border border-border rounded-lg text-muted-foreground hover:text-foreground hover:border-primary/30 transition-colors flex items-center justify-center gap-1.5"
                >
                  <Mail className="w-3.5 h-3.5" />
                  {t("billing.contactSales")}
                </button>
              </div>
            </div>
          </div>

          {/* Plan Cards */}
          <div>
            <h2 className="text-xl font-display text-foreground mb-5">{t("billing.availablePlans")}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {plans.map((plan) => {
                const isCurrent = plan.code === currentCode;
                const currentIdx = PLAN_ORDER.indexOf(currentCode);
                const planIdx = PLAN_ORDER.indexOf(plan.code);
                const isUpgrade = currentIdx >= 0 && planIdx > currentIdx;
                const isDowngrade = currentIdx > 0 && planIdx < currentIdx;

                return (
                  <div
                    key={plan.code}
                    data-testid={`plan-card-${plan.code}`}
                    className={`rounded-lg border bg-card p-5 space-y-4 flex flex-col transition-all duration-300 ${
                      isCurrent ? "border-primary ring-1 ring-primary/20 shadow-lg shadow-primary/5" : "border-border hover:border-primary/30"
                    }`}
                  >
                    {/* Plan Header */}
                    <div className="flex items-center gap-2">
                      <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${isCurrent ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                        {PLAN_ICONS[plan.code]}
                      </div>
                      <div>
                        <p className="font-display text-base text-foreground leading-tight">{plan.name}</p>
                        {isCurrent && <span className="text-[9px] bg-primary/10 text-primary px-1.5 py-px rounded-full font-medium">{t("billing.current")}</span>}
                      </div>
                    </div>

                    {/* Price */}
                    <div className="pb-2">
                      <p className="text-2xl font-display text-foreground">
                        {plan.price_monthly === null ? t("billing.custom") : plan.price_monthly === 0 ? t("billing.free") : `$${plan.price_monthly}`}
                      </p>
                      {plan.price_monthly !== null && plan.price_monthly > 0 && (
                        <span className="text-[10px] text-muted-foreground">{t("billing.perMonth")}</span>
                      )}
                      {plan.code === "trial" && <span className="text-[10px] text-muted-foreground block">14-day limit</span>}
                    </div>

                    {/* Limits */}
                    <div className="text-[11px] text-muted-foreground space-y-1 border-t border-border/50 pt-3">
                      <p className="flex justify-between"><span>{t("billing.cameras")}</span><span className="text-foreground font-medium">{plan.camera_limit === null ? "∞" : plan.camera_limit}</span></p>
                      <p className="flex justify-between"><span>Identities</span><span className="text-foreground font-medium">{plan.identity_limit === null ? "∞" : plan.identity_limit.toLocaleString()}</span></p>
                      <p className="flex justify-between"><span>Daily Events</span><span className="text-foreground font-medium">{plan.daily_event_limit === null ? "∞" : plan.daily_event_limit.toLocaleString()}</span></p>
                      {(plan.storage_limit_mb !== null && plan.storage_limit_mb > 0) && (
                        <p className="flex justify-between"><span>{t("billing.storage")}</span><span className="text-foreground font-medium">{plan.storage_limit_mb >= 1024 ? `${(plan.storage_limit_mb / 1024).toFixed(0)} GB` : `${plan.storage_limit_mb} MB`}</span></p>
                      )}
                      {(plan.tools_limit !== null && plan.tools_limit > 0) && (
                        <p className="flex justify-between"><span>{t("billing.tools")}</span><span className="text-foreground font-medium">{plan.tools_limit}</span></p>
                      )}
                      {plan.retention_days && (
                        <p className="flex justify-between"><span>{t("billing.retention")}</span><span className="text-foreground font-medium">{plan.retention_days}d</span></p>
                      )}
                    </div>

                    {/* Features */}
                    <ul className="space-y-0.5 flex-1 border-t border-border/50 pt-3">
                      {Object.entries(featureLabels).map(([key, label]) => (
                        <FeatureRow key={key} label={label} included={!!plan.features?.[key]} />
                      ))}
                    </ul>

                    {/* CTA */}
                    {canManage && (
                      <button
                        data-testid={`plan-cta-${plan.code}`}
                        onClick={() => handlePlanClick(plan)}
                        disabled={isCurrent || !!actionLoading}
                        className={`w-full py-2 text-sm rounded-lg font-medium transition-all ${
                          isCurrent
                            ? "border border-primary/40 text-primary cursor-default"
                            : plan.code === "enterprise"
                            ? "border border-border text-foreground hover:border-primary hover:text-primary"
                            : isUpgrade
                            ? "bg-primary text-primary-foreground hover:opacity-90"
                            : isDowngrade
                            ? "border border-border text-muted-foreground hover:text-foreground hover:border-foreground/30"
                            : "bg-primary text-primary-foreground hover:opacity-90"
                        } disabled:opacity-50`}
                      >
                        {actionLoading === plan.code ? t("common.loading") :
                         isCurrent ? t("billing.current") :
                         plan.code === "enterprise" ? t("billing.contactSales") :
                         !subscription && plan.code === "trial" ? t("billing.startTrial") :
                         isUpgrade ? t("billing.upgradePlan") :
                         isDowngrade ? t("billing.downgrade") :
                         t("billing.upgradePlan")}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Feature Comparison Table */}
          <div>
            <h2 className="text-xl font-display text-foreground mb-5">Feature Comparison</h2>
            <div className="rounded-lg border border-border bg-card overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border">
                    <th className="text-start p-3 text-muted-foreground font-medium">Feature</th>
                    {plans.map(p => (
                      <th key={p.code} className={`p-3 text-center font-medium ${p.code === currentCode ? "text-primary" : "text-foreground"}`}>
                        {p.name}
                        {p.code === currentCode && <span className="block text-[9px] text-primary">●</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    { label: t("billing.cameras"), key: "camera_limit" },
                    { label: "Identities", key: "identity_limit" },
                    { label: "Daily Events", key: "daily_event_limit" },
                    { label: t("billing.storage"), key: "storage_limit_mb", format: (v: number) => v >= 1024 ? `${(v/1024).toFixed(0)} GB` : `${v} MB` },
                    { label: t("billing.tools"), key: "tools_limit" },
                    { label: t("billing.retention"), key: "retention_days", format: (v: number) => `${v}d` },
                  ].map(row => (
                    <tr key={row.key} className="border-b border-border/50">
                      <td className="p-3 text-muted-foreground">{row.label}</td>
                      {plans.map(p => {
                        const val = (p as any)[row.key];
                        return (
                          <td key={p.code} className="p-3 text-center text-foreground">
                            {val === null ? "∞" : val === 0 ? "—" : row.format ? row.format(val) : val.toLocaleString()}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {Object.entries(featureLabels).map(([key, label]) => (
                    <tr key={key} className="border-b border-border/50">
                      <td className="p-3 text-muted-foreground">{label}</td>
                      {plans.map(p => (
                        <td key={p.code} className="p-3 text-center">
                          {p.features?.[key]
                            ? <Check className="w-4 h-4 text-primary mx-auto" strokeWidth={2} />
                            : <X className="w-4 h-4 text-muted-foreground/20 mx-auto" strokeWidth={1.5} />}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default Billing;
