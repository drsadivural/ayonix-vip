import { describe, expect, it } from "vitest";
import { facesOf, gradeOf, measurePhoto, photoAdvice, QUALITY_LIMITS, readReport, toGray, type FaceInPhoto, type GrayImage } from "@/lib/faceQuality";
import { errorsCsv, importTemplate, parseCsv, readImport } from "@/lib/personImport";
import { endDateInput, endMoment, isSearchedFor, personState } from "@/lib/personState";

/** A photo whose brightness at (x, y) is f(x, y). */
function photo(width: number, height: number, f: (x: number, y: number) => number): GrayImage {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = Math.max(0, Math.min(255, f(x, y)));
  return { data, width, height };
}
/** A busy, well lit pattern: sharp everywhere. */
const busy = (x: number, y: number) => 128 + 70 * Math.sin(x * 1.3) * Math.cos(y * 1.1);
const FACE: FaceInPhoto = {
  x: 200, y: 120, width: 240, height: 240, score: 0.95,
  points: { leftEye: { x: 270, y: 210 }, rightEye: { x: 370, y: 210 }, nose: { x: 320, y: 265 }, mouth: { x: 320, y: 310 } },
};
const NOW = new Date("2027-01-10T12:00:00Z");

describe("photo quality", () => {
  it("finds nothing to say about a sharp, well lit, frontal face", () => {
    const r = measurePhoto(photo(640, 480, busy), [FACE], true, NOW);
    expect(r.issues).toEqual([]);
    expect(r).toMatchObject({ width: 640, height: 480, faces: 1, face_px: 240, landmarks: "good", template: true, score: 100, measured_at: NOW.toISOString() });
    expect(Math.abs(r.yaw!)).toBeLessThan(1);
    expect(Math.abs(r.roll!)).toBeLessThan(1);
    expect(gradeOf(r)).toBe("good");
  });

  it("says when there is no face, and scores the photo nothing", () => {
    const r = measurePhoto(photo(640, 480, busy), []);
    expect(r.issues).toEqual(["no_face"]);
    expect(r.score).toBe(0);
    expect(r.face_px).toBeNull();
    expect(gradeOf(r)).toBe("replace");
  });

  it("measures the largest face and says there are others", () => {
    const small: FaceInPhoto = { x: 10, y: 10, width: 60, height: 60 };
    const r = measurePhoto(photo(640, 480, busy), [small, FACE]);
    expect(r.face_px).toBe(240);
    expect(r.issues).toEqual(["several_faces"]);
    expect(gradeOf(r)).toBe("usable");
  });

  it("tells a small photo and a small face", () => {
    const tiny: FaceInPhoto = { x: 20, y: 20, width: 70, height: 80 };
    const r = measurePhoto(photo(200, 200, busy), [tiny]);
    expect(r.issues).toEqual(expect.arrayContaining(["photo_small", "face_small"]));
    expect(r.face_px).toBe(70);
    expect(r.landmarks).toBe("none");
    expect(r.yaw).toBeNull();
  });

  it("tells a turned, a nodding and a tilted head from the face points", () => {
    const turned = measurePhoto(photo(640, 480, busy), [{ ...FACE, points: { ...FACE.points!, nose: { x: 385, y: 265 } } }]);
    expect(turned.yaw).toBeGreaterThan(QUALITY_LIMITS.yawMax);
    expect(turned.issues).toContain("turned");
    const nodding = measurePhoto(photo(640, 480, busy), [{ ...FACE, points: { ...FACE.points!, nose: { x: 320, y: 305 } } }]);
    expect(nodding.issues).toContain("nodding");
    const tilted = measurePhoto(photo(640, 480, busy), [{ ...FACE, points: { ...FACE.points!, rightEye: { x: 360, y: 260 } } }]);
    expect(tilted.roll).toBeGreaterThan(QUALITY_LIMITS.rollMax);
    expect(tilted.issues).toContain("tilted");
  });

  it("tells a blurred face from a sharp one", () => {
    const smooth = measurePhoto(photo(640, 480, (x, y) => 128 + 60 * Math.sin(x / 60) * Math.cos(y / 60)), [FACE]);
    expect(smooth.sharpness).toBeLessThan(QUALITY_LIMITS.sharpMin);
    expect(smooth.issues).toContain("blurred");
    expect(smooth.issues).not.toContain("covered");
  });

  it("tells a dark, an overexposed and a flat face", () => {
    expect(measurePhoto(photo(640, 480, (x, y) => busy(x, y) - 95), [FACE]).issues).toContain("dark");
    expect(measurePhoto(photo(640, 480, (x, y) => 215 + 30 * Math.sin(x * 1.3) * Math.cos(y * 1.1)), [FACE]).issues).toContain("bright");
    const flat = measurePhoto(photo(640, 480, (x, y) => 128 + 12 * Math.sin(x * 1.3) * Math.cos(y * 1.1)), [FACE]);
    expect(flat.contrast).toBeLessThan(QUALITY_LIMITS.contrastMin);
    expect(flat.issues).toContain("flat");
  });

  it("says the lower face may be covered when only the upper face has detail", () => {
    const masked = measurePhoto(photo(640, 480, (x, y) => (y < 250 ? busy(x, y) : 150)), [FACE]);
    expect(masked.lower_face_detail).toBeLessThan(QUALITY_LIMITS.lowerDetailMin);
    expect(masked.issues).toContain("covered");
  });

  it("marks face points that do not make a face as poor", () => {
    const upsideDown = { ...FACE, points: { ...FACE.points!, mouth: { x: 320, y: 180 } } };
    const r = measurePhoto(photo(640, 480, busy), [upsideDown]);
    expect(r.landmarks).toBe("poor");
    expect(r.issues).toContain("landmarks_poor");
  });

  it("says to replace a photo the engine made no template of, however good it looks", () => {
    const r = measurePhoto(photo(640, 480, busy), [FACE], false);
    expect(r.issues).toEqual(["no_template"]);
    expect(gradeOf(r)).toBe("replace");
  });

  it("reads a stored report safely", () => {
    const r = measurePhoto(photo(640, 480, busy), [FACE], true, NOW);
    expect(readReport(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(readReport(null)).toBeNull();
    expect(readReport({ score: "high" })).toBeNull();
    expect(readReport({ score: 400, issues: ["blurred", "made_up", 3] })).toMatchObject({ score: 100, issues: ["blurred"], landmarks: "none", template: null });
  });

  it("advises which photo to keep and which to replace", () => {
    const good = measurePhoto(photo(640, 480, busy), [FACE], true);
    const none = measurePhoto(photo(640, 480, busy), []);
    const soso = measurePhoto(photo(640, 480, busy), [{ ...FACE, points: { ...FACE.points!, nose: { x: 385, y: 265 } } }], true);
    expect(photoAdvice([{ id: "a", report: none }, { id: "b", report: good }, { id: "c", report: null }]))
      .toEqual({ best: "b", replace: ["a"], unmeasured: 1, needsBetter: false });
    expect(photoAdvice([{ id: "a", report: none }, { id: "c", report: soso }])).toMatchObject({ best: "c", replace: ["a"], needsBetter: true });
    expect(photoAdvice([])).toEqual({ best: null, replace: [], unmeasured: 0, needsBetter: false });
  });

  it("takes only the faces the detector is sure of, with its points in pixels", () => {
    const sure = { boundingBox: { originX: 200, originY: 100, width: 100, height: 120 }, categories: [{ score: 0.93 }],
      keypoints: [{ x: 0.5, y: 0.3 }, { x: 0.4, y: 0.3 }, { x: 0.45, y: 0.4 }, { x: 0.45, y: 0.5 }, { x: 0.6, y: 0.3 }, { x: 0.35, y: 0.3 }] };
    const guess = { boundingBox: { originX: 0, originY: 0, width: 470, height: 470 }, categories: [{ score: 0.31 }], keypoints: [] };
    const faces = facesOf([guess, sure, { categories: [{ score: 0.99 }] }], 640, 480);
    expect(faces).toHaveLength(1);
    expect(faces[0]).toMatchObject({ x: 200, y: 100, width: 100, height: 120, score: 0.93 });
    // The eyes are put left to right as they are in the image.
    expect(faces[0].points).toEqual({ leftEye: { x: 256, y: 144 }, rightEye: { x: 320, y: 144 }, nose: { x: 288, y: 192 }, mouth: { x: 288, y: 240 } });
    expect(facesOf(undefined, 10, 10)).toEqual([]);
    expect(facesOf([{ ...sure, keypoints: [] }], 640, 480)[0].points).toBeNull();
  });

  it("turns a canvas's colours into brightness", () => {
    const g = toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]), 2, 2);
    expect(Array.from(g.data)).toEqual([255, 0, 76, 149]);
  });
});

describe("a file of people", () => {
  it("reads cells with quotes, commas, doubled quotes and line breaks in them", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n\n"two\nlines",z\n')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["two\nlines", "z"]]);
  });

  it("takes semicolons or tabs between cells when the first line uses them", () => {
    expect(parseCsv("name;id\nAda;1")).toEqual([["name", "id"], ["Ada", "1"]]);
    expect(parseCsv("name\tid\nAda\t1")).toEqual([["name", "id"], ["Ada", "1"]]);
    expect(parseCsv("\uFEFFname,id\nAda,1")[0]).toEqual(["name", "id"]);
  });

  const fields = [{ key: "badge", label: "Badge number" }, { key: "dept", label: "Department" }];

  it("maps columns by name, whatever their case or spacing", () => {
    const p = readImport("First Name,LAST-NAME,Employee ID,E-mail,Category,Expires,Watchlists,Badge Number,dept,Shoe size\n Ada ,Lovelace,E-1,a@b.co,Employee; VIP,2030-01-31,Contractors|Night shift,17,IT,44\n", fields);
    expect(p.problem).toBeNull();
    expect(p.unknown).toEqual(["Shoe size"]);
    expect(p.columns).toEqual(["display_name", "surname", "external_id", "email", "tags", "valid_until", "lists", "badge", "dept"]);
    expect(p.rows).toEqual([{
      display_name: "Ada", surname: "Lovelace", external_id: "E-1", email: "a@b.co", tags: ["Employee", "VIP"],
      valid_until: "2030-01-31", lists: ["Contractors", "Night shift"], fields: { badge: "17", dept: "IT" },
    }]);
  });

  it("leaves out what the file has no column for, so an update changes only what is there", () => {
    const p = readImport("name,id\nAda,E-1\nGrace,\n");
    expect(p.rows).toEqual([{ display_name: "Ada", external_id: "E-1" }, { display_name: "Grace", external_id: "" }]);
    expect("surname" in p.rows[0]).toBe(false);
  });

  it("says why a file cannot be used", () => {
    expect(readImport("").problem).toBe("empty");
    expect(readImport("name,id\n").problem).toBe("empty");
    expect(readImport("surname,id\nLovelace,1\n").problem).toBe("no_name");
    expect(readImport("name\n" + "x\n".repeat(2001)).problem).toBe("too_many");
    expect(readImport("name\n" + "x\n".repeat(2000)).problem).toBeNull();
  });

  it("makes a file to start from that reads back as one row", () => {
    const p = readImport(importTemplate(fields), fields);
    expect(p.problem).toBeNull();
    expect(p.unknown).toEqual([]);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ display_name: "Ada", external_id: "E-1001", tags: ["Employee"], fields: { badge: "", dept: "" } });
  });

  it("writes the refused rows as a file", () => {
    const csv = errorsCsv([
      { row: 1, name: "Ada", external_id: "E-1", errors: [] },
      { row: 2, name: 'Mc"Coy', external_id: null, errors: ["A name is needed.", "Unknown category, \"x\"."] },
    ]);
    expect(parseCsv(csv)).toEqual([["row", "name", "id", "problems"], ["3", 'Mc"Coy', "", 'A name is needed. Unknown category, "x".']]);
  });
});

describe("where a person stands", () => {
  const now = new Date("2027-03-01T00:00:00Z");
  it("puts approval first, then the end date, then the template", () => {
    expect(personState({ approval: "pending", valid_until: "2020-01-01T00:00:00Z", status: "enrolled" }, now)).toBe("awaiting_approval");
    expect(personState({ approval: "rejected", status: "enrolled" }, now)).toBe("refused");
    expect(personState({ approval: "approved", valid_until: "2027-03-01T00:00:00Z", status: "enrolled" }, now)).toBe("expired");
    expect(personState({ approval: "approved", status: "pending" }, now)).toBe("no_template");
    expect(personState({ approval: "approved", valid_until: "2027-03-10T00:00:00Z", status: "enrolled" }, now)).toBe("expiring");
    expect(personState({ approval: "approved", valid_until: "2027-06-10T00:00:00Z", status: "enrolled" }, now)).toBe("active");
    expect(personState({ status: "enrolled" }, now)).toBe("active");
    expect(personState({ valid_until: "not a date", status: "enrolled" }, now)).toBe("active");
  });

  it("says who cameras look for", () => {
    expect(isSearchedFor({ approval: "approved", status: "enrolled" }, now)).toBe(true);
    expect(isSearchedFor({ approval: "approved", valid_until: "2027-03-05T00:00:00Z", status: "enrolled" }, now)).toBe(true);
    expect(isSearchedFor({ approval: "pending", status: "enrolled" }, now)).toBe(false);
    expect(isSearchedFor({ approval: "approved", valid_until: "2027-02-01T00:00:00Z", status: "enrolled" }, now)).toBe(false);
  });

  it("keeps an end date through its last day", () => {
    expect(endMoment("2027-03-31")).toBe("2027-04-01T00:00:00.000Z");
    expect(endDateInput("2027-04-01T00:00:00.000Z")).toBe("2027-03-31");
    expect(endDateInput(endMoment("2028-02-29"))).toBe("2028-02-29");
    expect(endMoment("")).toBeNull();
    expect(endMoment("31/03/2027")).toBeNull();
    expect(endDateInput(null)).toBe("");
    expect(endDateInput("rubbish")).toBe("");
  });
});
