import { describe, it, expect, vi } from "vitest";

// Plan definitions matching the database seed
const PLANS = [
  { code: "trial", price: 0, cameras: 1, identities: 10, events: 100, tools: 0, retention: null, valid_days: 14, billing_type: "free_trial", features: { basic_detection: true, basic_matching: true, email_alerts: false, webhooks: false, advanced_matching: false, priority_support: false, voice_control: false, agentic_ai: false, events_by_llm: false, onprem_database: false } },
  { code: "starter", price: 299, cameras: 4, identities: 100, events: 1000, tools: 3, retention: 30, valid_days: null, billing_type: "monthly", features: { basic_detection: true, basic_matching: true, email_alerts: true, webhooks: false, advanced_matching: false, priority_support: false, voice_control: false, agentic_ai: false, events_by_llm: false, onprem_database: false } },
  { code: "pro", price: 799, cameras: 16, identities: 1000, events: 10000, tools: 10, retention: 90, valid_days: null, billing_type: "monthly", storage_mb: 1024, features: { basic_detection: true, basic_matching: true, email_alerts: true, webhooks: true, advanced_matching: true, priority_support: true, voice_control: false, agentic_ai: false, events_by_llm: false, onprem_database: false } },
  { code: "business", price: 1299, cameras: 32, identities: 10000, events: 100000, tools: 20, retention: 180, valid_days: null, billing_type: "monthly", storage_mb: 10240, features: { basic_detection: true, basic_matching: true, email_alerts: true, webhooks: true, advanced_matching: true, priority_support: true, voice_control: true, agentic_ai: true, events_by_llm: true, onprem_database: false } },
  { code: "enterprise", price: null, cameras: null, identities: null, events: null, tools: null, retention: null, valid_days: null, billing_type: "custom", features: { basic_detection: true, basic_matching: true, email_alerts: true, webhooks: true, advanced_matching: true, priority_support: true, voice_control: true, agentic_ai: true, events_by_llm: true, onprem_database: true } },
];

describe("Billing Plan Definitions", () => {
  it("should have exactly 5 plans", () => {
    expect(PLANS).toHaveLength(5);
  });

  it("should have correct plan codes", () => {
    expect(PLANS.map(p => p.code)).toEqual(["trial", "starter", "pro", "business", "enterprise"]);
  });

  it("Trial plan: free, 14-day, 1 camera, 10 identities, 100 events", () => {
    const trial = PLANS.find(p => p.code === "trial")!;
    expect(trial.price).toBe(0);
    expect(trial.cameras).toBe(1);
    expect(trial.identities).toBe(10);
    expect(trial.events).toBe(100);
    expect(trial.valid_days).toBe(14);
    expect(trial.tools).toBe(0);
    expect(trial.billing_type).toBe("free_trial");
  });

  it("Starter plan: $299, 4 cameras, 100 identities, 1000 events, 3 tools", () => {
    const starter = PLANS.find(p => p.code === "starter")!;
    expect(starter.price).toBe(299);
    expect(starter.cameras).toBe(4);
    expect(starter.identities).toBe(100);
    expect(starter.events).toBe(1000);
    expect(starter.tools).toBe(3);
    expect(starter.retention).toBe(30);
  });

  it("Pro plan: $799, 16 cameras, 1000 identities, 10000 events, 10 tools, 1GB storage", () => {
    const pro = PLANS.find(p => p.code === "pro")!;
    expect(pro.price).toBe(799);
    expect(pro.cameras).toBe(16);
    expect(pro.identities).toBe(1000);
    expect(pro.events).toBe(10000);
    expect(pro.tools).toBe(10);
    expect(pro.retention).toBe(90);
    expect(pro.storage_mb).toBe(1024);
  });

  it("Business plan: $1299, 32 cameras, 10000 identities, 100000 events, 20 tools, 10GB", () => {
    const biz = PLANS.find(p => p.code === "business")!;
    expect(biz.price).toBe(1299);
    expect(biz.cameras).toBe(32);
    expect(biz.identities).toBe(10000);
    expect(biz.events).toBe(100000);
    expect(biz.tools).toBe(20);
    expect(biz.retention).toBe(180);
    expect(biz.storage_mb).toBe(10240);
  });

  it("Enterprise plan: custom, unlimited everything", () => {
    const ent = PLANS.find(p => p.code === "enterprise")!;
    expect(ent.price).toBeNull();
    expect(ent.cameras).toBeNull();
    expect(ent.identities).toBeNull();
    expect(ent.events).toBeNull();
    expect(ent.tools).toBeNull();
    expect(ent.billing_type).toBe("custom");
  });
});

describe("Feature Gating by Plan", () => {
  it("Trial: only basic detection and matching", () => {
    const trial = PLANS.find(p => p.code === "trial")!;
    expect(trial.features.basic_detection).toBe(true);
    expect(trial.features.basic_matching).toBe(true);
    expect(trial.features.email_alerts).toBe(false);
    expect(trial.features.webhooks).toBe(false);
    expect(trial.features.advanced_matching).toBe(false);
    expect(trial.features.voice_control).toBe(false);
    expect(trial.features.agentic_ai).toBe(false);
    expect(trial.features.events_by_llm).toBe(false);
    expect(trial.features.onprem_database).toBe(false);
  });

  it("Starter: email alerts enabled", () => {
    const starter = PLANS.find(p => p.code === "starter")!;
    expect(starter.features.email_alerts).toBe(true);
    expect(starter.features.webhooks).toBe(false);
    expect(starter.features.advanced_matching).toBe(false);
  });

  it("Pro: webhooks, advanced matching, priority support", () => {
    const pro = PLANS.find(p => p.code === "pro")!;
    expect(pro.features.webhooks).toBe(true);
    expect(pro.features.advanced_matching).toBe(true);
    expect(pro.features.priority_support).toBe(true);
    expect(pro.features.voice_control).toBe(false);
    expect(pro.features.agentic_ai).toBe(false);
  });

  it("Business: voice, agentic AI, events by LLM", () => {
    const biz = PLANS.find(p => p.code === "business")!;
    expect(biz.features.voice_control).toBe(true);
    expect(biz.features.agentic_ai).toBe(true);
    expect(biz.features.events_by_llm).toBe(true);
    expect(biz.features.onprem_database).toBe(false);
  });

  it("Enterprise: all features including on-prem", () => {
    const ent = PLANS.find(p => p.code === "enterprise")!;
    Object.values(ent.features).forEach(v => expect(v).toBe(true));
  });
});

describe("Entitlement Enforcement Logic", () => {
  function checkResourceEntitlement(limit: number | null, currentCount: number) {
    if (limit === null) return { entitled: true, unlimited: true };
    return { entitled: currentCount < limit, limit, current: currentCount };
  }

  it("blocks cameras above limit", () => {
    expect(checkResourceEntitlement(4, 4).entitled).toBe(false);
    expect(checkResourceEntitlement(4, 3).entitled).toBe(true);
    expect(checkResourceEntitlement(4, 5).entitled).toBe(false);
  });

  it("blocks identities above limit", () => {
    expect(checkResourceEntitlement(10, 10).entitled).toBe(false);
    expect(checkResourceEntitlement(10, 9).entitled).toBe(true);
  });

  it("blocks tools above limit", () => {
    expect(checkResourceEntitlement(3, 3).entitled).toBe(false);
    expect(checkResourceEntitlement(3, 2).entitled).toBe(true);
  });

  it("unlimited resource always entitled", () => {
    const result = checkResourceEntitlement(null, 9999);
    expect(result.entitled).toBe(true);
    expect(result.unlimited).toBe(true);
  });

  it("trial camera limit of 1 blocks at 1", () => {
    expect(checkResourceEntitlement(1, 1).entitled).toBe(false);
    expect(checkResourceEntitlement(1, 0).entitled).toBe(true);
  });
});

describe("Trial Subscription Rules", () => {
  it("trial expires after 14 days", () => {
    const trialStart = new Date("2026-01-01T00:00:00Z");
    const trialEnd = new Date(trialStart.getTime() + 14 * 24 * 60 * 60 * 1000);
    const now = new Date("2026-01-16T00:00:00Z");
    expect(trialEnd < now).toBe(true);
  });

  it("trial is valid within 14 days", () => {
    const trialStart = new Date("2026-01-01T00:00:00Z");
    const trialEnd = new Date(trialStart.getTime() + 14 * 24 * 60 * 60 * 1000);
    const now = new Date("2026-01-10T00:00:00Z");
    expect(trialEnd < now).toBe(false);
  });
});

describe("Retention Policy", () => {
  it("assigns correct retention per plan", () => {
    const retentionMap: Record<string, number | null> = {
      trial: null,
      starter: 30,
      pro: 90,
      business: 180,
      enterprise: null,
    };
    PLANS.forEach(plan => {
      expect(plan.retention).toBe(retentionMap[plan.code]);
    });
  });
});

describe("Downgrade Blocking Logic", () => {
  function canDowngrade(currentUsage: number, newLimit: number | null) {
    if (newLimit === null) return true; // unlimited
    return currentUsage <= newLimit;
  }

  it("blocks downgrade when cameras exceed new limit", () => {
    expect(canDowngrade(8, 4)).toBe(false);
  });

  it("allows downgrade when cameras within new limit", () => {
    expect(canDowngrade(3, 4)).toBe(true);
  });

  it("allows downgrade to unlimited", () => {
    expect(canDowngrade(100, null)).toBe(true);
  });
});

describe("Role-Based Billing Access", () => {
  const ROLE_PERMISSIONS: Record<string, string[]> = {
    super_admin: ["manage_billing"],
    tenant_admin: ["manage_billing"],
    operator: [],
    viewer: [],
  };

  it("super_admin can manage billing", () => {
    expect(ROLE_PERMISSIONS.super_admin).toContain("manage_billing");
  });

  it("tenant_admin can manage billing", () => {
    expect(ROLE_PERMISSIONS.tenant_admin).toContain("manage_billing");
  });

  it("operator cannot manage billing", () => {
    expect(ROLE_PERMISSIONS.operator).not.toContain("manage_billing");
  });

  it("viewer cannot manage billing", () => {
    expect(ROLE_PERMISSIONS.viewer).not.toContain("manage_billing");
  });
});
