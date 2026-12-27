/**
 * Alert rules: what the editor writes and refuses (src/components/alert-rules/present.ts),
 * against the server's own rules in supabase/migrations/20270101100000_alert_rules.sql.
 */
import { describe, expect, it } from "vitest";
import {
  canEscalate, canSimulate, channelState, channelTarget, crossesMidnight, dayNames, draftFromRule, duplicateDraft, emptyDraft,
  firingAbout, firingSimilarity, formatDuration, isEmail, isHttps, parseDays, parseEmails, ruleFromDraft, summariseSimulation,
  timezones, TRIGGER_FIELDS, TRIGGERS, validateDraft, type RuleDraft,
} from "@/components/alert-rules/present";
import type { AlertRule } from "@/components/alert-rules/data";
import { RULES_DICTIONARIES } from "@/components/alert-rules/strings";

/** Every condition key the server accepts (alert_rule_check). */
const SERVER_CONDITIONS = [
  "camera_ids", "group_ids", "site_ids", "person_ids", "device_ids", "min_similarity", "min_quality", "statuses", "metric",
  "above", "days_before", "actor_roles_except", "entities",
];

const full = (over: Partial<RuleDraft> = {}): RuleDraft => ({
  ...emptyDraft("Asia/Tokyo"),
  name: "  Night watch ", description: " At the doors ", enabled: true, priority: "critical",
  cameraIds: ["c1"], groupIds: ["g1"], siteIds: ["s1"], personIds: ["p1"], deviceIds: ["d1"],
  minSimilarity: "80", minQuality: "62.5", statuses: ["confirmed"], metric: "disk", above: "90", daysBefore: "7, 30 1",
  actorRolesExcept: ["system"], entities: ["camera"],
  scheduled: true, windows: [{ days: [5, 1], from: "22:00", to: "06:00" }],
  notifyRoles: ["admin"], notifyUsers: ["u1"], channelIds: ["ch1"], incident: true, incidentTitle: " Sighting ",
  cooldown: "120", maxPerHour: "30", escalate: true, escalateAfter: "5", escalateRoles: ["supervisor"], escalateChannels: ["ch1"],
  ...over,
});

describe("ruleFromDraft", () => {
  it("writes a watchlist rule with every section, as the server stores it", () => {
    const rule = ruleFromDraft(full());
    expect(rule).toEqual({
      name: "Night watch", description: "At the doors", enabled: true, trigger: "watchlist_match", priority: "critical",
      conditions: { camera_ids: ["c1"], group_ids: ["g1"], site_ids: ["s1"], person_ids: ["p1"], min_similarity: 0.8, min_quality: 0.625 },
      schedule: { timezone: "Asia/Tokyo", windows: [{ days: [1, 5], from: "22:00", to: "06:00" }] },
      actions: [
        { type: "notify", roles: ["admin"], user_ids: ["u1"] },
        { type: "create_incident", title: "Sighting" },
        { type: "channel", channel_id: "ch1" },
      ],
      cooldown_seconds: 120, max_per_hour: 30,
      escalation: { after_minutes: 5, notify_roles: ["supervisor"], channel_ids: ["ch1"], raise_priority: true },
      require_verification: true,
    });
  });

  it("keeps only the conditions the trigger honours, and only keys the server knows", () => {
    for (const trigger of TRIGGERS) {
      const { conditions } = ruleFromDraft(full({ trigger }));
      for (const key of Object.keys(conditions)) expect(SERVER_CONDITIONS, `${trigger}: ${key}`).toContain(key);
    }
    expect(ruleFromDraft(full({ trigger: "resource_warning" })).conditions).toEqual({ device_ids: ["d1"], site_ids: ["s1"], metric: "disk", above: 90 });
    expect(ruleFromDraft(full({ trigger: "license_expiring" })).conditions).toEqual({ days_before: [30, 7, 1] });
    expect(ruleFromDraft(full({ trigger: "incident_status" })).conditions)
      .toEqual({ camera_ids: ["c1"], group_ids: ["g1"], site_ids: ["s1"], statuses: ["confirmed"] });
    expect(ruleFromDraft(full({ trigger: "engine_offline" })).conditions).toEqual({});
    expect(Object.keys(ruleFromDraft(full({ trigger: "config_change" })).conditions).sort()).toEqual(["actor_roles_except", "entities"]);
  });

  it("never writes a notify action with no list, which the server would read as its default roles", () => {
    const notify = ruleFromDraft(full({ notifyRoles: [], notifyUsers: [] })).actions[0];
    expect(notify).toEqual({ type: "notify", roles: [] });
    expect(ruleFromDraft(full({ notify: false, incident: false, channelIds: [] })).actions).toEqual([]);
  });

  it("leaves out the schedule and the escalation when they are off, or cannot apply", () => {
    expect(ruleFromDraft(full({ scheduled: false })).schedule).toBeNull();
    expect(ruleFromDraft(full({ escalate: false })).escalation).toBeNull();
    expect(canEscalate("config_change")).toBe(false);
    expect(ruleFromDraft(full({ trigger: "config_change" })).escalation).toBeNull();
  });
});

describe("draftFromRule", () => {
  const saved = (rule: ReturnType<typeof ruleFromDraft>): AlertRule => ({
    ...rule, id: "r1", tenant_id: "t1", created_at: "", updated_at: "", last_fired_at: null,
  });

  it("gives back what was saved", () => {
    const first = ruleFromDraft(full());
    const again = ruleFromDraft(draftFromRule(saved(first)));
    expect(again).toEqual(first);
    expect(draftFromRule(saved(first)).minSimilarity).toBe("80");
  });

  it("shows a notify action with no keys as the roles the server would tell", () => {
    const d = draftFromRule(saved({ ...ruleFromDraft(full()), actions: [{ type: "notify" }] }));
    expect(d.notify).toBe(true);
    expect(d.notifyRoles).toEqual(["admin", "supervisor", "operator"]);
    expect(d.incident).toBe(false);
    expect(d.channelIds).toEqual([]);
  });

  it("makes a copy that is a new rule, switched off", () => {
    const d = duplicateDraft(saved(ruleFromDraft(full())), "Night watch (copy)");
    expect(d.id).toBeNull();
    expect(d.name).toBe("Night watch (copy)");
    expect(d.enabled).toBe(false);
  });
});

describe("validateDraft", () => {
  it("passes a complete rule, and a new one once it has a name", () => {
    expect(validateDraft(full(), ["ch1"])).toEqual([]);
    expect(validateDraft(emptyDraft(), [])).toEqual(["name"]);
  });

  it("refuses what the server would refuse", () => {
    expect(validateDraft(full({ enabled: true, notify: false, incident: false, channelIds: [], escalateChannels: [] }), [])).toContain("enabledNoAction");
    expect(validateDraft(full({ cooldown: "86401" }), ["ch1"])).toContain("cooldown");
    expect(validateDraft(full({ cooldown: "1.5" }), ["ch1"])).toContain("cooldown");
    expect(validateDraft(full({ maxPerHour: "0" }), ["ch1"])).toContain("maxPerHour");
    expect(validateDraft(full({ maxPerHour: "1001" }), ["ch1"])).toContain("maxPerHour");
    expect(validateDraft(full({ windows: [] }), ["ch1"])).toContain("noWindow");
    expect(validateDraft(full({ windows: [{ days: [], from: "09:00", to: "17:00" }] }), ["ch1"])).toContain("windowDays");
    expect(validateDraft(full({ windows: [{ days: [1], from: "9", to: "17:00" }] }), ["ch1"])).toContain("windowTimes");
    expect(validateDraft(full({ minSimilarity: "101" }), ["ch1"])).toContain("similarity");
    expect(validateDraft(full({ trigger: "license_expiring", daysBefore: "7, soon" }), ["ch1"])).toContain("daysBefore");
    expect(validateDraft(full({ escalateAfter: "0" }), ["ch1"])).toContain("escalateAfter");
    expect(validateDraft(full(), [])).toContain("channelGone");
  });

  it("refuses a rule that could never do anything", () => {
    expect(validateDraft(full({ notifyRoles: [], notifyUsers: [] }), ["ch1"])).toContain("notifyNobody");
    expect(validateDraft(full({ windows: [{ days: [1], from: "09:00", to: "09:00" }] }), ["ch1"])).toContain("windowEmpty");
    expect(validateDraft(full({ escalateRoles: [], escalateChannels: [], escalateRaise: false }), ["ch1"])).toContain("escalateNothing");
  });

  it("does not judge fields the trigger does not use", () => {
    expect(validateDraft(full({ trigger: "camera_offline", minSimilarity: "500", daysBefore: "x" }), ["ch1"])).toEqual([]);
  });
});

describe("small things", () => {
  it("reads days before expiry", () => {
    expect(parseDays("30, 7 1;7")).toEqual([30, 7, 1]);
    expect(parseDays("")).toEqual([]);
    expect(parseDays("91")).toBeNull();
    expect(parseDays("a week")).toBeNull();
  });

  it("knows a window that runs past midnight", () => {
    expect(crossesMidnight({ from: "22:00", to: "06:00" })).toBe(true);
    expect(crossesMidnight({ from: "09:00", to: "17:00" })).toBe(false);
    expect(crossesMidnight({ from: "09:00", to: "09:00" })).toBe(false);
    expect(crossesMidnight({ from: "", to: "06:00" })).toBe(false);
  });

  it("writes durations and days as the language does", () => {
    expect(formatDuration(300, "en")).toBe("5 min");
    expect(formatDuration(7200, "en")).toBe("2 hr");
    expect(formatDuration(45, "en")).toBe("45 sec");
    expect(formatDuration(90, "en")).toBe("90 sec");
    expect(dayNames("en")).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(dayNames("ja")[0]).toBe("月");
    expect(timezones("Mars/Olympus").slice(0, 2)).toEqual(["UTC", "Mars/Olympus"]);
  });

  it("says a channel works only once a test has been delivered", () => {
    expect(channelState({ verified_at: null, last_error: null })).toBe("untested");
    expect(channelState({ verified_at: "2027-01-01T00:00:00Z", last_error: null })).toBe("verified");
    expect(channelState({ verified_at: "2027-01-01T00:00:00Z", last_error: "the host name was not found" })).toBe("failing");
    expect(channelTarget({ kind: "email", config: { to: ["a@x.test", "b@x.test"] } })).toBe("a@x.test, b@x.test");
    expect(channelTarget({ kind: "webhook", config: { url: "https://h.test/x" } })).toBe("https://h.test/x");
    expect(channelTarget({ kind: "teams", config: { host: "x.webhook.office.com" } })).toBe("x.webhook.office.com");
  });

  it("checks addresses", () => {
    expect(parseEmails("a@x.test, b@x.test\na@x.test")).toEqual(["a@x.test", "b@x.test"]);
    expect(isEmail("a@x.test")).toBe(true);
    expect(isEmail("a@x")).toBe(false);
    expect(isHttps("https://h.test/x")).toBe(true);
    expect(isHttps("http://h.test/x")).toBe(false);
  });

  it("counts a simulation, and only some triggers have one", () => {
    expect(summariseSimulation([{ outcome: "would_fire" }, { outcome: "cooldown" }, { outcome: "would_fire" }, { outcome: "outside_schedule" }]))
      .toEqual({ total: 4, would_fire: 2, cooldown: 1, rate_limited: 0, outside_schedule: 1 });
    expect(TRIGGERS.filter(canSimulate)).toEqual(["watchlist_match", "person_match", "camera_offline", "device_offline", "engine_offline"]);
    expect(Object.keys(TRIGGER_FIELDS).sort()).toEqual([...TRIGGERS].sort());
  });

  it("says what a firing was about", () => {
    const f = { context: { person_name: "Jordan Vale", camera_name: "Main gate", similarity: 0.94 } };
    expect(firingAbout(f)).toBe("Jordan Vale · Main gate");
    expect(firingSimilarity(f)).toBe(0.94);
    expect(firingSimilarity({ context: {} })).toBeNull();
  });
});

describe("the five languages", () => {
  const keys = Object.keys(RULES_DICTIONARIES.en).sort();

  it.each(["ja", "ar", "es", "ru"] as const)("%s has every phrase, with the same blanks", (locale) => {
    const d = RULES_DICTIONARIES[locale] as Record<string, string>;
    expect(Object.keys(d).sort()).toEqual(keys);
    const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const k of keys) {
      expect(d[k].trim(), k).not.toBe("");
      expect(blanks(d[k]), k).toEqual(blanks((RULES_DICTIONARIES.en as Record<string, string>)[k]));
    }
  });

  it("never calls a similarity score a chance, nor an unreviewed match a confirmed one", () => {
    for (const text of Object.values(RULES_DICTIONARIES.en)) {
      expect(text).not.toMatch(/probabilit|confidence|% chance|likelihood/i);
    }
    expect(RULES_DICTIONARIES.en["trigger.watchlist_match"]).toMatch(/potential/i);
  });
});
