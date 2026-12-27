/**
 * What a licence key says beyond its edition (add-on modules, limits, the
 * grace period), as the server stores it for the database to enforce.
 */
import { describe, expect, it } from "vitest";
import { LICENCE_MODULES, licenceEntitlements, type LicensePayload } from "../../supabase/functions/_shared/license";
import { readFileSync } from "node:fs";

const key = (entitlements: unknown): LicensePayload =>
  ({ licenseId: "L1", product: "FRS", expiryUtc: "2030-01-01T00:00:00Z", entitlements } as LicensePayload);

describe("a licence's entitlements", () => {
  it("are nothing for a key issued before they existed", () => {
    expect(licenceEntitlements({ licenseId: "L0", product: "FRS", expiryUtc: "2030-01-01T00:00:00Z" })).toEqual({});
    expect(licenceEntitlements(null)).toEqual({});
    expect(licenceEntitlements(key("everything"))).toEqual({});
  });

  it("keep add-ons, limits, the grace period and the kind of licence", () => {
    expect(licenceEntitlements(key({
      addons: ["maps", "audit", "maps"], maxSites: 3, maxUsers: 25, maxEdgeDevices: 4, graceDays: 30,
      licenceType: "subscription", maintenanceUntil: "2028-06-30",
    }))).toEqual({
      addons: ["audit", "maps"], maxSites: 3, maxUsers: 25, maxEdgeDevices: 4, graceDays: 30,
      licenceType: "subscription", maintenanceUntil: "2028-06-30T00:00:00.000Z",
    });
  });

  it("drop what they do not know and what makes no sense", () => {
    expect(licenceEntitlements(key({
      addons: ["maps", "root_access", 7], maxSites: -1, maxUsers: 2.5, graceDays: 365, licenceType: "forever",
      maintenanceUntil: "someday", superuser: true,
    }))).toEqual({ addons: ["maps"] });
    expect(licenceEntitlements(key({ addons: ["nope"] }))).toEqual({});
  });

  it("an exact module list is kept even when empty: Standard only", () => {
    expect(licenceEntitlements(key({ modules: [] }))).toEqual({ modules: [] });
    expect(licenceEntitlements(key({ modules: ["incidents", "bogus"] }))).toEqual({ modules: ["incidents"] });
  });

  it("names the same modules as the database and the key generator", () => {
    const sql = readFileSync("supabase/migrations/20261229100000_enterprise_foundation.sql", "utf8");
    const fn = /create or replace function public\.edition_modules[\s\S]*?\$\$;/.exec(sql)![0];
    const enterprise = /in \('enterprise', 'local'\) then array\[([\s\S]*?)\]/.exec(fn)![1];
    const inDatabase = [...enterprise.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
    expect([...LICENCE_MODULES].sort()).toEqual(inDatabase);
    const generator = readFileSync("scripts/generate-license.mjs", "utf8");
    const listed = /const MODULES = \[([\s\S]*?)\];/.exec(generator)![1];
    expect([...listed.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()).toEqual(inDatabase);
  });
});
