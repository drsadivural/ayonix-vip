/**
 * The dashboard's pure logic (src/components/dashboard/present.ts): the place
 * and period in the address, the moments a period covers, the chart's
 * buckets, and the page's text in five languages.
 */
import { describe, expect, it } from "vitest";
import {
  NO_FILTERS, chartBuckets, finerThanSite, hasPlace, licenceTone, parseFilters, periodBounds, periodDays, writeFilters,
} from "@/components/dashboard/present";
import { DICTIONARIES } from "@/components/dashboard/strings";

const SITE = "11111111-1111-4111-8111-111111111111";
const BUILDING = "22222222-2222-4222-8222-222222222222";
const FLOOR = "33333333-3333-4333-8333-333333333333";
const GROUP = "44444444-4444-4444-8444-444444444444";
const q = (s: string) => new URLSearchParams(s);

describe("the filters in the address", () => {
  it("are the last 24 hours everywhere when nothing is asked", () => {
    expect(parseFilters(q(""))).toEqual(NO_FILTERS);
  });

  it("read a place, a group and a period", () => {
    expect(parseFilters(q(`site=${SITE}&building=${BUILDING}&floor=${FLOOR}&group=${GROUP}&period=7d`))).toEqual({
      site: SITE, building: BUILDING, floor: FLOOR, group: GROUP, period: "7d", from: null, to: null,
    });
  });

  it("ignore what is not a place or a period, rather than send it to the server", () => {
    const f = parseFilters(q("site=drop%20table&group=7&period=forever"));
    expect(f).toEqual(NO_FILTERS);
  });

  it("a building needs its site and a floor its building", () => {
    expect(parseFilters(q(`building=${BUILDING}&floor=${FLOOR}`))).toMatchObject({ site: null, building: null, floor: null });
    expect(parseFilters(q(`site=${SITE}&floor=${FLOOR}`))).toMatchObject({ site: SITE, building: null, floor: null });
  });

  it("a custom period needs its days, in either order", () => {
    expect(parseFilters(q("period=custom"))).toMatchObject({ period: "24h", from: null, to: null });
    expect(parseFilters(q("period=custom&from=2026-12-24&to=2026-12-20"))).toMatchObject({ period: "custom", from: "2026-12-20", to: "2026-12-24" });
    expect(parseFilters(q("period=custom&from=2026-12-24"))).toMatchObject({ period: "custom", from: "2026-12-24", to: "2026-12-24" });
    // Days are only for the custom period.
    expect(parseFilters(q("period=7d&from=2026-12-20&to=2026-12-24"))).toMatchObject({ period: "7d", from: null, to: null });
  });

  it("are written back the same, leaving other parameters and writing nothing for the usual view", () => {
    const f = { site: SITE, building: BUILDING, floor: null, group: GROUP, period: "custom" as const, from: "2026-12-20", to: "2026-12-24" };
    const written = writeFilters(q("tab=x"), f);
    expect(written.get("tab")).toBe("x");
    expect(parseFilters(written)).toEqual(f);
    expect(writeFilters(written, NO_FILTERS).toString()).toBe("tab=x");
    // Choosing another site drops the building of the old one.
    expect(writeFilters(q(""), { ...NO_FILTERS, building: BUILDING }).toString()).toBe("");
  });

  it("know when a place is chosen, and when it is finer than a site", () => {
    expect(hasPlace(NO_FILTERS)).toBe(false);
    expect(hasPlace({ ...NO_FILTERS, site: SITE })).toBe(true);
    expect(finerThanSite({ ...NO_FILTERS, site: SITE })).toBe(false);
    expect(finerThanSite({ ...NO_FILTERS, group: GROUP })).toBe(true);
    expect(finerThanSite({ ...NO_FILTERS, site: SITE, building: BUILDING })).toBe(true);
  });
});

describe("the moments a period covers", () => {
  const now = new Date(2026, 11, 27, 14, 37, 12);
  const at = (y: number, m: number, d: number, h = 0) => new Date(y, m, d, h).toISOString();

  it("the last 24 hours are exactly that", () => {
    const b = periodBounds({ period: "24h", from: null, to: null }, now);
    expect(b.until).toBe(now.toISOString());
    expect(Date.parse(b.until) - Date.parse(b.since)).toBe(24 * 3_600_000);
  });

  it("today starts at midnight here", () => {
    expect(periodBounds({ period: "today", from: null, to: null }, now)).toEqual({ since: at(2026, 11, 27), until: now.toISOString() });
  });

  it("today is never an empty period, which the server would refuse", () => {
    const b = periodBounds({ period: "today", from: null, to: null }, new Date(2026, 11, 27));
    expect(Date.parse(b.until)).toBeGreaterThan(Date.parse(b.since));
  });

  it("7 and 30 days are today and the 6 or 29 days before it, from midnight", () => {
    expect(periodBounds({ period: "7d", from: null, to: null }, now).since).toBe(at(2026, 11, 21));
    expect(periodBounds({ period: "30d", from: null, to: null }, now).since).toBe(at(2026, 10, 28));
    expect(periodDays("7d", now)).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(periodDays("24h", now)).toEqual({ from: "2026-12-27", to: "2026-12-27" });
  });

  it("a custom range is whole days, the last included", () => {
    expect(periodBounds({ period: "custom", from: "2026-12-20", to: "2026-12-24" }, now)).toEqual({ since: at(2026, 11, 20), until: at(2026, 11, 25) });
  });
});

describe("the chart's buckets", () => {
  it("every hour of the period, with zero where the database counted nothing", () => {
    const since = new Date(2026, 11, 27, 0).getTime();
    const iso = (h: number, min = 0) => new Date(since + h * 3_600_000 + min * 60_000).toISOString();
    const buckets = chartBuckets({
      since: iso(0), until: iso(5, 30), bucket: "hour",
      series: [{ t: iso(1), total: 4, matched: 3 }, { t: iso(5), total: 2, matched: 0 }],
    }, "en-GB");
    expect(buckets).toHaveLength(6);
    expect(buckets.map((b) => b.total)).toEqual([0, 4, 0, 0, 0, 2]);
    expect(buckets.map((b) => b.matches)).toEqual([0, 3, 0, 0, 0, 0]);
    expect(buckets[1]).toMatchObject({ start: since + 3_600_000, end: since + 2 * 3_600_000, unknown: 1, time: "01:00" });
    expect(buckets[1].title).toContain("01:00 – 02:00");
    // The last hour is so far: it ends when the period does.
    expect(buckets[5].end).toBe(since + 5.5 * 3_600_000);
    expect(buckets.reduce((s, b) => s + b.total, 0)).toBe(6);
  });

  it("days when the database bucketed by day", () => {
    const since = new Date(2026, 11, 21).getTime();
    const day = 86_400_000;
    const buckets = chartBuckets({
      since: new Date(since).toISOString(), until: new Date(since + 6 * day + 3_600_000).toISOString(), bucket: "day",
      series: [{ t: new Date(since + 5 * day).toISOString(), total: 29, matched: 24 }],
    }, "en-GB");
    expect(buckets).toHaveLength(7);
    expect(buckets[5]).toMatchObject({ total: 29, matches: 24, unknown: 5, time: "26 Dec", title: "26 Dec" });
    expect(buckets[0].total).toBe(0);
  });

  it("nothing for a period that is not one", () => {
    expect(chartBuckets({ since: "x", until: "y", bucket: "hour", series: [] })).toEqual([]);
  });
});

describe("the licence's colour", () => {
  it("is nothing alarming while active, amber in grace, red when it has run out", () => {
    expect(licenceTone("active")).toBe("muted");
    expect(licenceTone("trial")).toBe("muted");
    expect(licenceTone("grace")).toBe("warn");
    expect(licenceTone("expired")).toBe("bad");
    expect(licenceTone("none")).toBe("bad");
  });
});

describe("the page's text", () => {
  const keys = Object.keys(DICTIONARIES.en).sort();

  it("is whole in each of the five languages, with the same placeholders", () => {
    for (const locale of ["ja", "ar", "es", "ru"] as const) {
      const dict = DICTIONARIES[locale] as Record<string, string>;
      expect(Object.keys(dict).sort()).toEqual(keys);
      for (const key of keys) {
        const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
        expect(holes(dict[key]), `${locale} ${key}`).toEqual(holes((DICTIONARIES.en as Record<string, string>)[key]));
        expect(dict[key].trim(), `${locale} ${key}`).not.toBe("");
      }
      // Translated, not copied (a few words are the same everywhere, as FPS is).
      const same = keys.filter((k) => dict[k] === (DICTIONARIES.en as Record<string, string>)[k]);
      expect(same.length, `${locale}: ${same.join(", ")}`).toBeLessThanOrEqual(2);
    }
  });

  it("calls a watchlist match potential, and never an identification", () => {
    const en = DICTIONARIES.en as Record<string, string>;
    expect(en["watchlist.title"]).toBe("Potential watchlist matches");
    expect(en["watchlist.hint"]).toMatch(/unverified/i);
    for (const value of Object.values(en)) expect(value).not.toMatch(/identif|probab|% chance/i);
  });
});
