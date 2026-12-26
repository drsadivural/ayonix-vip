/**
 * Following the faces in a video (lib/videoFaceTracks) and drawing them on it
 * (lib/videoFaceOverlay).
 *
 * The video check listed one person several times and several people as one:
 * an 8×8 picture hash took different people in the same scene for one face
 * (the scene around them looks alike) and one person a second later for
 * another. Faces are now followed by where they are, at which moment.
 */
import { describe, expect, it, vi } from "vitest";
import {
  seenTogether,
  assignFaces,
  boxAt,
  continuation,
  cosine,
  FaceGroups,
  lookGap,
  MAX_GAP_S,
  MAX_SIGHTINGS,
  nearestSighting,
  rowsFrom,
  shownAt,
  withSighting,
  worthRetrying,
  LONGEST_GAP_S,
  type Box,
  type FaceTrack,
  type TrackPosition,
} from "@/lib/videoFaceTracks";
import { computeContainMapping } from "@/lib/videoCoordMapper";
import { affordableLevels, viewsFor, ZOOM_LEVELS } from "@/lib/tiledFaceDetection";
import { drawVideoFaces, toPlayer, TONE_COLORS } from "@/lib/videoFaceOverlay";
import type { VerifyOutcome } from "@/lib/videoVerify";

const box = (x: number, y: number, w = 100): Box => ({ x, y, width: w, height: w });
const at = (t: number, b: Box): TrackPosition => ({ seenAt: [{ t, box: b }] });

function track(id: string, seenAt: Array<[number, Box]>, outcome: VerifyOutcome | null = null, extra: Partial<FaceTrack> = {}): FaceTrack {
  return {
    id,
    seenAt: seenAt.map(([t, b]) => ({ t, box: b })),
    seen: seenAt.length,
    thumbnail: `blob:${id}`,
    sentWidth: seenAt[0][1].width,
    tries: 1,
    outcome,
    ...extra,
  };
}

const match = (personId: string, name: string, confidence: number): VerifyOutcome => ({
  status: "match",
  match: { personId, name, confidence, cosine: null, tags: [] },
});

describe("continuing a face", () => {
  it("is the same face where it was, a moment later", () => {
    expect(continuation(at(1, box(100, 100)), box(100, 100), 1.5)).toBe(0);
    const moved = continuation(at(1, box(100, 100)), box(150, 100), 1.5);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual(1);
  });

  it("is someone else when too far, too different in size, or unseen too long", () => {
    // Half a second on, three face widths away.
    expect(continuation(at(1, box(100, 100)), box(400, 100), 1.5)).toBeNull();
    // Twice the size.
    expect(continuation(at(1, box(100, 100)), box(100, 100, 200), 1.5)).toBeNull();
    // Unseen for longer than the gap allowed.
    expect(continuation(at(1, box(100, 100)), box(100, 100), 1 + MAX_GAP_S + 0.1)).toBeNull();
  });

  it("allows a longer gap where looks come less often, but never forever", () => {
    expect(lookGap(0.5)).toBe(MAX_GAP_S);
    expect(lookGap(1.6)).toBeCloseTo(4);
    expect(lookGap(10)).toBe(LONGEST_GAP_S);
    expect(continuation(at(1, box(100, 100)), box(105, 100), 4.3)).toBeNull();
    expect(continuation(at(1, box(100, 100)), box(105, 100), 4.3, lookGap(1.6))).not.toBeNull();
  });

  it("finds a face again when the video is played back a little", () => {
    expect(continuation(at(5, box(100, 100)), box(100, 100), 4.2)).not.toBeNull();
  });

  it("compares with where the face was at about that moment", () => {
    const walked: TrackPosition = { seenAt: [{ t: 0, box: box(0, 0) }, { t: 10, box: box(900, 0) }] };
    expect(nearestSighting(walked, 1)?.t).toBe(0);
    expect(continuation(walked, box(10, 0), 1)).not.toBeNull(); // back near the start
    expect(continuation(walked, box(890, 0), 9.5)).not.toBeNull();
    expect(continuation(walked, box(10, 0), 9.5)).toBeNull();
  });
});

describe("one look's faces", () => {
  it("never makes two faces in the same frame one person", () => {
    const one = at(1, box(100, 100));
    // Two people side by side, both close enough to continue the one face.
    expect(assignFaces([one], [box(110, 100), box(160, 100)], 1.5)).toEqual([0, -1]);
  });

  it("joins the closest pairs first", () => {
    const a = at(1, box(100, 100));
    const b = at(1, box(220, 100));
    // Both moved right; the box at 240 is b's, the one at 120 is a's.
    expect(assignFaces([a, b], [box(240, 100), box(120, 100)], 1.5)).toEqual([1, 0]);
  });

  it("starts a new face for one that continues nobody", () => {
    expect(assignFaces([at(1, box(100, 100))], [box(900, 500)], 1.5)).toEqual([-1]);
    expect(assignFaces([], [box(1, 1), box(500, 1)], 0)).toEqual([-1, -1]);
  });
});

describe("sightings", () => {
  it("are kept in video-time order, one per moment, the latest few hundred", () => {
    let s = withSighting([], { t: 2, box: box(0, 0) });
    s = withSighting(s, { t: 1, box: box(1, 0) });
    s = withSighting(s, { t: 3, box: box(2, 0) });
    s = withSighting(s, { t: 2, box: box(9, 0) }); // looked at the same moment again
    expect(s.map((x) => x.t)).toEqual([1, 2, 3]);
    expect(s[1].box.x).toBe(9);
    let many: ReturnType<typeof withSighting> = [];
    for (let i = 0; i < MAX_SIGHTINGS + 5; i++) many = withSighting(many, { t: i, box: box(0, 0) });
    expect(many).toHaveLength(MAX_SIGHTINGS);
    expect(many[0].t).toBe(5);
  });
});

describe("drawing a face", () => {
  it("shows it around the moments it was seen", () => {
    const tr = at(5, box(0, 0));
    expect(shownAt(tr, 5.5)).toBe(true);
    expect(shownAt(tr, 7)).toBe(false);
    expect(shownAt(tr, 7, 3)).toBe(true);
  });

  it("follows its motion between looks, half a second and half a face ahead at most", () => {
    const tr: TrackPosition = { seenAt: [{ t: 1, box: box(100, 100) }, { t: 1.5, box: box(150, 100) }] };
    expect(boxAt(tr, 1.5).x).toBe(150);
    expect(boxAt(tr, 1.75).x).toBeCloseTo(175);
    expect(boxAt(tr, 9).x).toBeLessThanOrEqual(150 + 0.5 * box(0, 0).width + 1e-9); // never off the face
    expect(boxAt(tr, 9).x).toBeGreaterThan(150);
    expect(boxAt(tr, 1.2).x).toBeCloseTo(120); // between two looks: on its way from one to the other
    expect(boxAt(at(1, box(7, 7)), 3).x).toBe(7); // seen once: where it was
  });

  it("maps the video's pixels onto a letterboxed player", () => {
    // A 16:9 video in a 4:3 player: bars above and below.
    const m = computeContainMapping(1920, 1080, 800, 600);
    expect(m.scale).toBeCloseTo(800 / 1920);
    expect(m.offsetX).toBe(0);
    expect(m.offsetY).toBeCloseTo((600 - 450) / 2);
    const b = toPlayer({ x: 960, y: 540, width: 192, height: 108 }, m);
    expect(b.x).toBeCloseTo(400);
    expect(b.y).toBeCloseTo(300);
    expect(b.width).toBeCloseTo(80);
  });

  it("draws a box and what recognition said, under the box at the top of the frame", () => {
    const calls: Array<[string, unknown[]]> = [];
    const record = (name: string) => (...args: unknown[]) => { calls.push([name, args]); };
    const ctx = new Proxy({ measureText: () => ({ width: 50 }) } as Record<string, unknown>, {
      get: (target, prop: string) => (prop in target ? target[prop] : record(prop)),
      set: (target, prop: string, value) => { target[prop] = value; calls.push([`set:${prop}`, [value]]); return true; },
    }) as unknown as CanvasRenderingContext2D;
    const m = computeContainMapping(1000, 1000, 500, 500);
    drawVideoFaces(ctx, [
      { box: { x: 200, y: 400, width: 100, height: 100 }, label: "Ada 91%", tone: "match" },
      { box: { x: 600, y: 0, width: 100, height: 100 }, label: "No match", tone: "nomatch" },
    ], m, 500, 500);
    const rects = calls.filter(([n]) => n === "strokeRect").map(([, a]) => a);
    expect(rects).toEqual([[100, 200, 50, 50], [300, 0, 50, 50]]);
    const texts = calls.filter(([n]) => n === "fillText");
    expect(texts.map(([, a]) => a[0])).toEqual(["Ada 91%", "No match"]);
    // The second face touches the top: its label goes below the box.
    expect(texts[1][1][2] as number).toBeGreaterThan(50);
    expect(calls.some(([n, a]) => n === "set:strokeStyle" && a[0] === TONE_COLORS.match)).toBe(true);
    expect(calls.some(([n, a]) => n === "set:strokeStyle" && a[0] === TONE_COLORS.nomatch)).toBe(true);
  });
});

describe("recognising a face again", () => {
  const sent = { sentQuality: 0.4, tries: 1 };
  it("only after an inconclusive answer, with a clearly better picture, a few times at most", () => {
    expect(worthRetrying({ ...sent, outcome: null }, 0.9)).toBe(false); // still waiting
    expect(worthRetrying({ ...sent, outcome: match("p", "Ada", 0.9) }, 0.9)).toBe(false);
    expect(worthRetrying({ ...sent, outcome: { status: "nomatch" } }, 0.5)).toBe(false);
    expect(worthRetrying({ ...sent, outcome: { status: "nomatch" } }, 0.6)).toBe(true);
    expect(worthRetrying({ ...sent, outcome: { status: "noface" } }, 0.6)).toBe(true);
    expect(worthRetrying({ sentQuality: 0.4, tries: 3, outcome: { status: "noface" } }, 1)).toBe(false);
  });
});

describe("the results list", () => {
  it("lists each person once, however often they came back, and each unknown face on its own", () => {
    const rows = rowsFrom([
      track("a1", [[1, box(0, 0)], [1.5, box(0, 0)]], match("p1", "Ada", 0.8)),
      track("u1", [[2, box(500, 0)]], { status: "nomatch" }),
      track("a2", [[9, box(0, 0)], [9.5, box(0, 0)], [10, box(0, 0)]], match("p1", "Ada", 0.93)),
      track("u2", [[0.5, box(900, 0)]], { status: "nomatch" }),
      track("w", [[3, box(300, 0)]], null, { score: 0.9 }),
      track("glimpse", [[4, box(300, 0)]], null, { score: 0.62 }),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["face:u2", "person:p1", "face:u1", "face:w"]);
    const ada = rows[1];
    expect(ada.trackIds).toEqual(["a1", "a2"]);
    expect(ada.seen).toBe(5);
    expect(ada.firstT).toBe(1);
    expect(ada.lastT).toBe(10);
    // The surest view of her is the one shown.
    expect(ada.thumbnail).toBe("blob:a2");
    expect(ada.outcome?.match?.confidence).toBe(0.93);
  });

  it("keeps two different people apart even when both are unknown", () => {
    expect(rowsFrom([track("x", [[1, box(0, 0)]], { status: "nomatch" }), track("y", [[1, box(400, 0)]], { status: "nomatch" })])).toHaveLength(2);
  });

  it("lists an unknown person once when their templates show two faces were one person", () => {
    const groups = new FaceGroups();
    groups.join("u1", "u3");
    const rows = rowsFrom(
      [
        track("u1", [[1, box(0, 0, 60)]], { status: "nomatch" }),
        track("u2", [[2, box(500, 0)]], { status: "nomatch" }),
        track("u3", [[8, box(0, 0, 140)]], { status: "nomatch" }, { sentWidth: 140 }),
      ],
      (id) => groups.root(id),
    );
    expect(rows.map((r) => r.trackIds)).toEqual([["u1", "u3"], ["u2"]]);
    // Shown by the biggest view of them.
    expect(rows[0].thumbnail).toBe("blob:u3");
    expect(rows[0].firstT).toBe(1);
    expect(rows[0].lastT).toBe(8);
  });

  it("gives nobody a name for having been followed from someone recognised", () => {
    // In a crowd the next face where one was lost can be someone else's.
    const followed = new FaceGroups();
    followed.join("a", "u");
    const alike = new FaceGroups();
    const rows = rowsFrom(
      [track("a", [[1, box(0, 0)]], match("p1", "Ada", 0.9)), track("u", [[2, box(0, 0)]], { status: "nomatch" })],
      (id) => followed.root(id),
      (id) => alike.root(id),
    );
    expect(rows.map((r) => [r.trackIds, r.outcome?.status])).toEqual([[["a"], "match"], [["u"], "nomatch"]]);
  });

  it("joins a face not recognised to the person it was found to be", () => {
    const groups = new FaceGroups();
    groups.join("a", "u");
    const rows = rowsFrom(
      [track("u", [[1, box(0, 0)]], { status: "nomatch" }), track("a", [[4, box(0, 0)]], match("p1", "Ada", 0.9))],
      (id) => groups.root(id),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe("person:p1");
    expect(rows[0].trackIds.sort()).toEqual(["a", "u"]);
    expect(rows[0].firstT).toBe(1);
    expect(rows[0].outcome?.match?.name).toBe("Ada");
  });

  it("leaves out what the server found no face in", () => {
    const rows = rowsFrom([track("n", [[1, box(0, 0)]], { status: "noface" }), track("u", [[1, box(400, 0)]], { status: "nomatch" })]);
    expect(rows.map((r) => r.key)).toEqual(["face:u"]);
  });
});

describe("faces that are one person", () => {
  it("are grouped together, through any chain of them", () => {
    const g = new FaceGroups();
    g.join("a", "b");
    g.join("c", "d");
    expect(g.root("b")).toBe(g.root("a"));
    expect(g.root("c")).not.toBe(g.root("a"));
    g.join("d", "b");
    expect(new Set(["a", "b", "c", "d"].map((x) => g.root(x))).size).toBe(1);
    expect(g.root("lone")).toBe("lone");
    g.clear();
    expect(g.root("b")).toBe("b");
  });

  it("are compared by the angle between their templates", () => {
    expect(cosine([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 3])).toBeCloseTo(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });
});

// The drawing loop needs nothing beyond the mapping and a 2D context.
vi.mock("@/lib/typography", () => ({ scaledPx: (px: number) => px, canvasFont: (px: number) => `${px}px sans-serif` }));

describe("how closely to look while playing", () => {
  const choices = [ZOOM_LEVELS, [2, 3, 4], [2, 3]];
  it("counts the views of a look", () => {
    // 1280×720: the frame, then 3 + 6 + 12 + 28 tiles.
    expect(viewsFor(1280, 720, [2, 3, 4])).toBe(1 + 3 + 6 + 12);
    expect(viewsFor(1280, 720, ZOOM_LEVELS)).toBe(50);
  });

  it("looks at every level where this computer can, less closely where it cannot", () => {
    expect(affordableLevels(1280, 720, 2, 150, choices)).toEqual(ZOOM_LEVELS); // 50 views × 2 ms
    expect(affordableLevels(1280, 720, 5, 150, choices)).toEqual([2, 3, 4]); // 22 × 5 ms
    expect(affordableLevels(1280, 720, 25, 150, choices)).toEqual([2, 3]); // nothing fits: the quickest
    expect(affordableLevels(1280, 720, 0, 150, choices)).toEqual([2, 3, 4]); // not measured yet
  });
});

describe("a face hidden for a while", () => {
  const seen = { seenAt: [{ t: 1, box: box(100, 100) }] };
  it("does not go on as the next face that comes up there", () => {
    expect(assignFaces([seen], [box(102, 100)], 1.8, MAX_GAP_S, [1, 1.2, 1.4, 1.6, 1.8])).toEqual([-1]);
  });
  it("goes on after a blink, or where nobody looked in between", () => {
    expect(assignFaces([seen], [box(102, 100)], 1.4, MAX_GAP_S, [1, 1.2, 1.4])).toEqual([0]);
    expect(assignFaces([seen], [box(102, 100)], 2.2, MAX_GAP_S, [1, 2.2])).toEqual([0]);
  });
  it("goes on after a blink only near where it was", () => {
    expect(assignFaces([seen], [box(100 + 0.7 * box(0, 0).width, 100)], 1.4, MAX_GAP_S, [1, 1.4])).toEqual([0]);
    expect(assignFaces([seen], [box(100 + 0.7 * box(0, 0).width, 100)], 1.4, MAX_GAP_S, [1, 1.2, 1.4])).toEqual([-1]);
  });
  it("is another person than one in the video at the same moment", () => {
    expect(seenTogether([seen], [{ seenAt: [{ t: 1, box: box(400, 100) }] }])).toBe(true);
    expect(seenTogether([seen], [{ seenAt: [{ t: 2, box: box(400, 100) }] }])).toBe(false);
  });
});
