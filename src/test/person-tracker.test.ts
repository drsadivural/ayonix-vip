/**
 * People followed through their faces being lost.
 *
 * Asked for: "Even face is lost and came back, continue from the same
 * tracker (internally apply a person tracker and if person is lost and came
 * back, understand it is same person. For this, consider person wearing,
 * accessories etc)."
 */
import { describe, expect, it } from "vitest";
import {
  bhattacharyya,
  BINS,
  blendLooks,
  histogram,
  lookBelowFace,
  lookOfBody,
  lookSimilarity,
  personBoxes,
  type Appearance,
  type NBox,
  type Snapshot,
} from "@/lib/personAppearance";
import { faceOnBody, PersonTracker } from "@/lib/personTracker";
import { TrackIdentities } from "@/lib/trackIdentities";
import { VideoPeople } from "@/lib/videoPeople";

type RGB = [number, number, number];

/** A picture `w` x `h` of one colour, with rectangles (picture fractions) painted on it. */
function picture(w: number, h: number, bg: RGB, rects: Array<{ box: NBox; rgb: RGB }>): Snapshot {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = bg;
      for (const r of rects) {
        if (x >= r.box.x * w && x < (r.box.x + r.box.w) * w && y >= r.box.y * h && y < (r.box.y + r.box.h) * h) c = r.rgb;
      }
      const i = (y * w + x) * 4;
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** A person standing in `body`: hair, a shirt and trousers of the given colours. */
function person(body: NBox, hair: RGB, shirt: RGB, trousers: RGB) {
  const { x, y, w, h } = body;
  return [
    { box: { x, y, w, h: h * 0.14 }, rgb: hair },
    { box: { x: x + w * 0.3, y: y + h * 0.05, w: w * 0.4, h: h * 0.1 }, rgb: [224, 172, 140] as RGB }, // face
    { box: { x, y: y + h * 0.16, w, h: h * 0.42 }, rgb: shirt },
    { box: { x, y: y + h * 0.58, w, h: h * 0.42 }, rgb: trousers },
  ];
}

const GREY: RGB = [128, 128, 130];
const BLACK: RGB = [20, 20, 22];
const BROWN: RGB = [90, 60, 30];
const RED: RGB = [200, 30, 30];
const BLUE: RGB = [30, 60, 200];
const GREEN: RGB = [40, 160, 60];
const WHITE: RGB = [235, 235, 235];

const bodyBox = (x: number, y = 0.1, w = 0.2, h = 0.8): NBox => ({ x, y, w, h });
const faceOf = (b: NBox): NBox => ({ x: b.x + b.w * 0.3, y: b.y + b.h * 0.05, w: b.w * 0.4, h: b.h * 0.1 });

function looks(body: NBox, hair: RGB, shirt: RGB, trousers: RGB): Appearance {
  const snap = picture(160, 120, GREY, person(body, hair, shirt, trousers));
  return lookOfBody(snap, body)!;
}

describe("what a person wears", () => {
  it("is a colour histogram per region: hues for colours, lightness for greys", () => {
    const red = histogram(picture(20, 20, RED, []), 0, 0, 20, 20)!;
    const darkRed = histogram(picture(20, 20, [120, 18, 18], []), 0, 0, 20, 20)!;
    const blue = histogram(picture(20, 20, BLUE, []), 0, 0, 20, 20)!;
    const black = histogram(picture(20, 20, BLACK, []), 0, 0, 20, 20)!;
    const white = histogram(picture(20, 20, WHITE, []), 0, 0, 20, 20)!;
    expect(red.length).toBe(BINS);
    expect(bhattacharyya(red, red)).toBeCloseTo(1, 5);
    // The same shirt in less light is still that colour.
    expect(bhattacharyya(red, darkRed)).toBeGreaterThan(0.95);
    expect(bhattacharyya(red, blue)).toBeLessThan(0.1);
    // Black and white are as different as red and blue.
    expect(bhattacharyya(black, white)).toBeLessThan(0.1);
    // Too small a region says nothing.
    expect(histogram(picture(20, 20, RED, []), 0, 0, 3, 3)).toBeNull();
  });

  it("tells people apart by hair or hat, upper and lower clothes, the upper counting most", () => {
    const b = bodyBox(0.4);
    const a = looks(b, BROWN, RED, BLUE);
    expect(lookSimilarity(a, looks(b, BROWN, RED, BLUE))).toBeCloseTo(1, 5);
    const otherShirt = lookSimilarity(a, looks(b, BROWN, GREEN, BLUE))!;
    const otherTrousers = lookSimilarity(a, looks(b, BROWN, RED, BLACK))!;
    const otherHat = lookSimilarity(a, looks(b, WHITE, RED, BLUE))!;
    expect(otherShirt).toBeLessThan(otherTrousers);
    expect(otherTrousers).toBeLessThan(1);
    expect(otherHat).toBeLessThan(1);
    expect(otherShirt).toBeLessThan(0.6);
  });

  it("leaves out a region cut off by the edge of the picture", () => {
    const close = bodyBox(0.4, 0.2, 0.3, 0.8); // runs off the bottom: no legs
    const snap = picture(160, 120, GREY, person(close, BROWN, RED, BLUE));
    const l = lookOfBody(snap, close)!;
    expect(l.torso).toBeDefined();
    expect(l.legs).toBeUndefined();
    const top = bodyBox(0.4, 0, 0.2, 0.8); // starts at the top: no head
    expect(lookOfBody(picture(160, 120, GREY, person(top, BROWN, RED, BLUE)), top)!.head).toBeUndefined();
  });

  it("is seen around a face too: the hair above it and the clothes below the chin", () => {
    const b = bodyBox(0.4);
    const snap = picture(160, 120, GREY, person(b, BROWN, RED, BLUE));
    const fromFace = lookBelowFace(snap, faceOf(b))!;
    expect(fromFace.torso).toBeDefined();
    expect(lookSimilarity(fromFace, lookOfBody(snap, b))).toBeGreaterThan(0.9);
  });

  it("is kept up to date gently", () => {
    const b = bodyBox(0.4);
    const red = looks(b, BROWN, RED, BLUE);
    const green = looks(b, BROWN, GREEN, BLUE);
    const mixed = blendLooks(red, green, 0.3)!;
    expect(lookSimilarity(mixed, red)!).toBeGreaterThan(lookSimilarity(mixed, green)!);
    expect(blendLooks(null, red)).toBe(red);
    expect(blendLooks(red, null)).toBe(red);
  });
});

describe("the person detector's answer", () => {
  it("is people's boxes in picture fractions, cut to the picture", () => {
    const boxes = personBoxes({
      detections: [
        { boundingBox: { originX: 100, originY: 50, width: 200, height: 400 }, categories: [{ categoryName: "person", score: 0.9 }] },
        { boundingBox: { originX: 600, originY: -20, width: 100, height: 300 }, categories: [{ categoryName: "person", score: 0.5 }] },
        { boundingBox: { originX: 10, originY: 10, width: 50, height: 50 }, categories: [{ categoryName: "dog", score: 0.9 }] },
      ],
    }, 640, 480);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toEqual({ x: 100 / 640, y: 50 / 480, w: 200 / 640, h: 400 / 480 });
    expect(boxes[1].y).toBe(0);
    expect(boxes[1].x + boxes[1].w).toBeCloseTo(1, 6);
    expect(personBoxes(null, 640, 480)).toEqual([]);
  });
});

describe("a face on a body", () => {
  it("sits at the top of the person's box", () => {
    const b = bodyBox(0.4);
    expect(faceOnBody(faceOf(b), b)).toBe(true);
    // Someone shorter in front of them, at chest height: not their face.
    expect(faceOnBody({ x: 0.45, y: 0.55, w: 0.08, h: 0.08 }, b)).toBe(false);
    // A face beside the body.
    expect(faceOnBody({ x: 0.7, y: 0.12, w: 0.08, h: 0.08 }, b)).toBe(false);
  });
});

describe("following a person", () => {
  const bob = bodyBox(0.2);
  const bobLook = looks(bob, BROWN, RED, BLUE);

  it("keeps one person for one face, frame after frame", () => {
    const t = new PersonTracker();
    const a = t.faces([{ key: "f1", box: faceOf(bob) }], 0)[0];
    const b = t.faces([{ key: "f1", box: faceOf(bob) }], 33)[0];
    expect(a.kind).toBe("new");
    expect(b).toEqual({ personId: a.personId, kind: "same" });
  });

  it("continues the person when the face comes back on the body followed all along", () => {
    const t = new PersonTracker();
    t.bodies([{ box: bob, look: bobLook }], 0);
    const first = t.faces([{ key: "f1", box: faceOf(bob) }], 0)[0];
    // Turned away for 4 s: no face, the body still followed.
    for (let ms = 400; ms <= 4000; ms += 400) {
      t.bodies([{ box: { ...bob, x: bob.x + ms / 100000 }, look: bobLook }], ms);
      expect(t.inSight(ms).has(first.personId)).toBe(true);
    }
    const back = t.faces([{ key: "f2", box: faceOf({ ...bob, x: bob.x + 0.04 }) }], 4100)[0];
    expect(back).toEqual({ personId: first.personId, kind: "body" });
  });

  it("continues the person when a face comes back where one was lost a moment ago", () => {
    const t = new PersonTracker();
    const first = t.faces([{ key: "f1", box: faceOf(bob) }], 0)[0];
    const back = t.faces([{ key: "f2", box: { ...faceOf(bob), x: faceOf(bob).x + 0.01 } }], 1800)[0];
    expect(back).toEqual({ personId: first.personId, kind: "near" });
    // Too late is not "a moment ago".
    const t2 = new PersonTracker();
    t2.faces([{ key: "f1", box: faceOf(bob) }], 0);
    expect(t2.faces([{ key: "f2", box: faceOf(bob) }], 6000)[0].kind).toBe("new");
  });

  it("knows someone who left and came back by what they wear, as a lead to confirm", () => {
    const t = new PersonTracker();
    t.bodies([{ box: bob, look: bobLook }], 0);
    const first = t.faces([{ key: "f1", box: faceOf(bob), look: bobLook }], 0)[0];
    // Someone else in the meantime.
    const alice = bodyBox(0.6);
    t.bodies([{ box: alice, look: looks(alice, BLACK, GREEN, BLACK) }], 30_000);
    t.faces([{ key: "f9", box: faceOf(alice) }], 30_000);
    // Bob comes back a minute later, at the other side of the picture.
    const again = bodyBox(0.7);
    t.bodies([{ box: again, look: looks(again, BROWN, RED, BLUE) }], 60_000);
    const back = t.faces([{ key: "f3", box: faceOf(again) }], 60_000)[0];
    expect(back.personId).toBe(first.personId);
    expect(back.kind).toBe("look");
    expect(back.similarity).toBeGreaterThan(0.84);
    // From then on it is his face's own track.
    expect(t.faces([{ key: "f3", box: faceOf(again) }], 60_033)[0].kind).toBe("same");
  });

  it("finds a person by looks from the face alone, without a body", () => {
    const t = new PersonTracker();
    const snap = picture(160, 120, GREY, person(bob, BROWN, RED, BLUE));
    const first = t.faces([{ key: "f1", box: faceOf(bob), look: lookBelowFace(snap, faceOf(bob)) }], 0)[0];
    const there = bodyBox(0.6);
    const snap2 = picture(160, 120, GREY, person(there, BROWN, RED, BLUE));
    const back = t.faces([{ key: "f2", box: faceOf(there), look: lookBelowFace(snap2, faceOf(there)) }], 20_000)[0];
    expect(back).toMatchObject({ personId: first.personId, kind: "look" });
  });

  it("does not take someone in other clothes for them", () => {
    const t = new PersonTracker();
    t.bodies([{ box: bob, look: bobLook }], 0);
    const first = t.faces([{ key: "f1", box: faceOf(bob) }], 0)[0];
    const other = bodyBox(0.6);
    t.bodies([{ box: other, look: looks(other, BROWN, GREEN, BLACK) }], 30_000);
    const face = t.faces([{ key: "f2", box: faceOf(other) }], 30_000)[0];
    expect(face.personId).not.toBe(first.personId);
    expect(face.kind).toBe("new");
  });

  it("does not guess between two people who look alike", () => {
    const t = new PersonTracker();
    const left = bodyBox(0.1);
    const right = bodyBox(0.6);
    t.bodies([{ box: left, look: looks(left, BLACK, BLACK, BLACK) }, { box: right, look: looks(right, BLACK, BLACK, BLACK) }], 0);
    t.faces([{ key: "a", box: faceOf(left) }, { key: "b", box: faceOf(right) }], 0);
    const back = bodyBox(0.35);
    t.bodies([{ box: back, look: looks(back, BLACK, BLACK, BLACK) }], 60_000);
    expect(t.faces([{ key: "c", box: faceOf(back) }], 60_000)[0].kind).toBe("new");
  });

  it("does not hand a person to another face while they are still in sight", () => {
    const t = new PersonTracker();
    t.bodies([{ box: bob, look: bobLook }], 0);
    const first = t.faces([{ key: "f1", box: faceOf(bob), look: bobLook }], 0)[0];
    // Bob's face is missed for one frame; a stranger in the same clothes
    // appears across the room at that moment.
    const twin = bodyBox(0.7);
    const twinFace = t.faces([{ key: "f2", box: faceOf(twin), look: looks(twin, BROWN, RED, BLUE) }], 100)[0];
    expect(twinFace.personId).not.toBe(first.personId);
    // Nor to a face that is not on Bob's body, while the person detector sees him.
    t.bodies([{ box: bob, look: bobLook }], 3000);
    const elsewhere = t.faces([{ key: "f3", box: faceOf(bodyBox(0.75)), look: bobLook }], 3000)[0];
    expect(elsewhere.personId).not.toBe(first.personId);
  });

  it("keeps two people crossing apart by their clothes", () => {
    const t = new PersonTracker();
    const a = bodyBox(0.3);
    const b = bodyBox(0.5);
    const lookA = looks(a, BROWN, RED, BLUE);
    const lookB = looks(b, BROWN, GREEN, BLACK);
    const [idA, idB] = t.bodies([{ box: a, look: lookA }, { box: b, look: lookB }], 0);
    // They swap places: by position each would be the other.
    const [nowB, nowA] = t.bodies([{ box: { ...a, x: 0.32 }, look: lookB }, { box: { ...b, x: 0.48 }, look: lookA }], 400);
    expect(nowA).toBe(idA);
    expect(nowB).toBe(idB);
  });

  it("forgets people after a while, the longest gone first", () => {
    const t = new PersonTracker({ memoryMs: 60_000, maxPersons: 2 });
    t.faces([{ key: "a", box: faceOf(bodyBox(0.1)) }], 0);
    t.faces([{ key: "b", box: faceOf(bodyBox(0.4)) }], 1000);
    t.faces([{ key: "c", box: faceOf(bodyBox(0.7)) }], 2000);
    expect(t.size).toBe(2);
    expect(t.has("a")).toBe(false);
    t.faces([], 70_000);
    expect(t.size).toBe(0);
  });
});

describe("a name after the person is found again by looks", () => {
  const ana = { personId: "p1", name: "Ana", category: "Employee", confidence: 0.95 } as never;
  const ben = { personId: "p2", name: "Ben", category: "Employee", confidence: 0.6 } as never;

  it("waits for the face to be recognised", () => {
    const ids = new TrackIdentities();
    ids.matched("pt_1", ana);
    ids.suspend("pt_1");
    expect(ids.get("pt_1")).toBeNull();
    // Recognised again: the name is back.
    ids.matched("pt_1", ana);
    expect(ids.get("pt_1")).toMatchObject({ name: "Ana" });
  });

  it("gives way to whoever the face turns out to be, or to no one", () => {
    const ids = new TrackIdentities();
    ids.matched("pt_1", ana);
    ids.suspend("pt_1");
    // A weaker match to someone else still wins: the looks were only a lead.
    expect(ids.matched("pt_1", ben)).toMatchObject({ name: "Ben" });
    ids.matched("pt_2", ana);
    ids.suspend("pt_2");
    expect(ids.unmatched("pt_2", 0)).toBeNull();
    expect(ids.get("pt_2")).toBeNull();
  });
});

describe("the video check's people", () => {
  const bob = bodyBox(0.2);
  const face = (trackId: string, box: NBox, isNew: boolean) => ({ trackId, box, isNew });

  it("links a new face back on the body followed all along to the person's earlier face", () => {
    const v = new VideoPeople();
    v.look(1, [{ box: bob }], [face("vf_a", faceOf(bob), true)]);
    // Turned away for three seconds: no face, the body still seen.
    for (let t = 1.5; t <= 4; t += 0.5) expect(v.look(t, [{ box: bob }], []).size).toBe(0);
    const back = v.look(4.5, [{ box: bob }], [face("vf_b", faceOf(bob), true)]);
    expect(back.get("vf_b")).toEqual({ trackId: "vf_a", kind: "body" });
  });

  it("says nothing of faces it keeps following, or of someone new", () => {
    const v = new VideoPeople();
    v.look(1, null, [face("vf_a", faceOf(bob), true)]);
    expect(v.look(1.5, null, [face("vf_a", faceOf(bob), false)]).size).toBe(0);
    expect(v.look(2, null, [face("vf_c", faceOf(bodyBox(0.7)), true)]).size).toBe(0);
  });

  it("forgets everyone when the video is played back from earlier", () => {
    const v = new VideoPeople();
    v.look(10, [{ box: bob }], [face("vf_a", faceOf(bob), true)]);
    expect(v.look(2, [{ box: bob }], [face("vf_b", faceOf(bob), true)]).size).toBe(0);
  });
});
