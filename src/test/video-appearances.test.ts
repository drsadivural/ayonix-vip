/** When a result was in the video: its appearances, and the player's clock. */
import { describe, expect, it } from "vitest";
import { appearanceAt, appearancesOf, clock, rulerTicks } from "@/lib/videoAppearances";

const track = (...ts: number[]) => ({ seenAt: ts.map((t) => ({ t, box: { x: 0, y: 0, width: 1, height: 1 } })) });

describe("Video appearances", () => {
  it("joins sightings close together and splits where the person was gone", () => {
    const list = appearancesOf([track(3.4, 3.9, 4.4), track(8.7, 9.2), track(4.8)]);
    expect(list).toEqual([{ start: 3.4, end: 4.8 }, { start: 8.7, end: 9.2 }]);
  });

  it("knows which appearance the video is in", () => {
    const list = [{ start: 3.4, end: 4.8 }, { start: 8.7, end: 9.2 }];
    expect(appearanceAt(list, 1)).toBe(-1);
    expect(appearanceAt(list, 4)).toBe(0);
    expect(appearanceAt(list, 21)).toBe(1);
  });

  it("shows time as the player does", () => {
    expect(clock(21)).toBe("00:21.0");
    expect(clock(27.34)).toBe("00:27.3");
    expect(clock(83.5)).toBe("01:23.5");
    expect(clock(3723.4)).toBe("1:02:03.4");
  });

  it("puts round marks on the ruler, ending at the video's length", () => {
    expect(rulerTicks(27.3)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 27.3]);
  });
});
