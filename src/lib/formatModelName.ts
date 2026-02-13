/**
 * Centralized display-name mapping for model/engine labels.
 * Only affects UI text — internal identifiers remain unchanged.
 */

const displayNameMap: Record<string, string> = {
  // MediaPipe variants
  "Mediapipe": "MP",
  "MediaPipe": "MP",
  "mediapipe": "MP",
  "MediaPipe Face Detector": "MP Face Detector",

  // ArcFace variants
  "Arcface": "AF Model",
  "ArcFace": "AF Model",
  "arcface": "AF Model",
  "ArcFace-R100": "AF-R100",
  "ArcFace-R50": "AF-R50",

  // BlazeFace variants
  "Blaze_face_short_range": "bl_face_short_range",
  "blaze_face_short_range": "bl_face_short_range",
  "BlazeFaceShortRange": "bl_face_short_range",
  "blaze_face_short_range (float16)": "bl_face_short_range (float16)",
};

/**
 * Returns the mapped display name if present, otherwise returns rawName unchanged.
 * Only for UI rendering — never use to change internal model loading identifiers.
 */
export function formatModelName(rawName: string): string {
  return displayNameMap[rawName] ?? rawName;
}
