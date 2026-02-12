/**
 * Mock analytics data generator for surveillance console.
 * Simulates face detection/recognition frames for up to 4 camera streams.
 */
import type {
  AnalyticsFrame,
  DetectedFace,
  PersonCategory,
  NormalizedBBox,
  FaceLandmarks,
} from "@/types/verification";

const MOCK_PERSONS: Array<{
  personId: string;
  name: string;
  category: PersonCategory;
  photoUrl?: string;
}> = [
  { personId: "p_001", name: "Dr. Sarah Chen", category: "VIP", photoUrl: "https://i.pravatar.cc/80?u=sarah_chen" },
  { personId: "p_002", name: "James Okoro", category: "Employee", photoUrl: "https://i.pravatar.cc/80?u=james_okoro" },
  { personId: "p_003", name: "Elena Vasquez", category: "Guest", photoUrl: "https://i.pravatar.cc/80?u=elena_vasquez" },
  { personId: "p_004", name: "Director Li Wei", category: "VIP", photoUrl: "https://i.pravatar.cc/80?u=li_wei" },
  { personId: "p_005", name: "Marcus Reed", category: "Blacklist", photoUrl: "https://i.pravatar.cc/80?u=marcus_reed" },
  { personId: "p_006", name: "Yuki Tanaka", category: "Employee", photoUrl: "https://i.pravatar.cc/80?u=yuki_tanaka" },
  { personId: "p_007", name: "Alex Petrov", category: "Guest", photoUrl: "https://i.pravatar.cc/80?u=alex_petrov" },
];

// Persistent track states per camera for continuity
const trackStates = new Map<
  string,
  Array<{
    trackId: string;
    cx: number;
    cy: number;
    vx: number;
    vy: number;
    personIdx: number;
    ttl: number;
  }>
>();

let frameCounter = 0;

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

function ensureTracks(cameraId: string) {
  if (!trackStates.has(cameraId)) {
    const count = 1 + Math.floor(Math.random() * 3);
    const tracks = [];
    for (let i = 0; i < count; i++) {
      tracks.push({
        trackId: `t_${cameraId}_${i}`,
        cx: 0.2 + Math.random() * 0.6,
        cy: 0.25 + Math.random() * 0.5,
        vx: (Math.random() - 0.5) * 0.008,
        vy: (Math.random() - 0.5) * 0.005,
        personIdx: Math.floor(Math.random() * MOCK_PERSONS.length),
        ttl: 200 + Math.floor(Math.random() * 300),
      });
    }
    trackStates.set(cameraId, tracks);
  }
  return trackStates.get(cameraId)!;
}

function buildLandmarks(cx: number, cy: number, w: number, h: number): FaceLandmarks {
  return {
    leftEye: { x: cx - w * 0.18, y: cy - h * 0.12 },
    rightEye: { x: cx + w * 0.18, y: cy - h * 0.12 },
    noseTip: { x: cx, y: cy + h * 0.05 },
    mouthLeft: { x: cx - w * 0.14, y: cy + h * 0.22 },
    mouthRight: { x: cx + w * 0.14, y: cy + h * 0.22 },
  };
}

export function generateMockFrame(cameraId: string): AnalyticsFrame {
  frameCounter++;
  const tracks = ensureTracks(cameraId);

  // Update positions
  for (const t of tracks) {
    t.cx = clamp(t.cx + t.vx + (Math.random() - 0.5) * 0.003, 0.1, 0.9);
    t.cy = clamp(t.cy + t.vy + (Math.random() - 0.5) * 0.002, 0.15, 0.85);
    t.ttl--;
    // Bounce
    if (t.cx < 0.12 || t.cx > 0.88) t.vx *= -1;
    if (t.cy < 0.17 || t.cy > 0.83) t.vy *= -1;
  }

  // Occasionally add/remove tracks
  if (Math.random() < 0.01 && tracks.length < 5) {
    tracks.push({
      trackId: `t_${cameraId}_${Date.now()}`,
      cx: Math.random() < 0.5 ? 0.1 : 0.9,
      cy: 0.3 + Math.random() * 0.4,
      vx: (Math.random() - 0.5) * 0.006,
      vy: (Math.random() - 0.5) * 0.004,
      personIdx: Math.floor(Math.random() * MOCK_PERSONS.length),
      ttl: 150 + Math.floor(Math.random() * 200),
    });
  }

  // Remove expired
  const alive = tracks.filter((t) => t.ttl > 0);
  trackStates.set(cameraId, alive.length > 0 ? alive : tracks.slice(0, 1));

  const faces: DetectedFace[] = (trackStates.get(cameraId) || []).map((t) => {
    const w = 0.08 + Math.random() * 0.04;
    const h = w * 1.3;
    const bbox: NormalizedBBox = {
      x: t.cx - w / 2,
      y: t.cy - h / 2,
      w,
      h,
    };
    const person = MOCK_PERSONS[t.personIdx];
    return {
      trackId: t.trackId,
      bbox,
      landmarks: buildLandmarks(t.cx, t.cy, w, h),
      quality: 0.7 + Math.random() * 0.25,
      recognition: {
        personId: person.personId,
        name: person.name,
        category: person.category,
        confidence: 0.78 + Math.random() * 0.2,
        photoUrl: person.photoUrl,
      },
    };
  });

  return {
    cameraId,
    timestamp: Date.now(),
    frameId: frameCounter,
    faces,
  };
}

// Simulated camera list
export const MOCK_CAMERAS = [
  { id: "cam_001", name: "Main Entrance", status: "ONLINE" as const, location: "Building A", fps: 30, resolution: "1920×1080" },
  { id: "cam_002", name: "Lobby North", status: "ONLINE" as const, location: "Building A", fps: 25, resolution: "1920×1080" },
  { id: "cam_003", name: "Parking Garage B2", status: "ONLINE" as const, location: "Garage", fps: 15, resolution: "1280×720" },
  { id: "cam_004", name: "Server Room", status: "ONLINE" as const, location: "Building B", fps: 30, resolution: "1920×1080" },
  { id: "cam_005", name: "East Wing Corridor", status: "OFFLINE" as const, location: "Building A", fps: 0, resolution: "1920×1080" },
  { id: "cam_006", name: "Executive Suite", status: "ONLINE" as const, location: "Building A", fps: 30, resolution: "3840×2160" },
  { id: "cam_007", name: "Loading Dock", status: "ONLINE" as const, location: "Warehouse", fps: 15, resolution: "1280×720" },
  { id: "cam_008", name: "Roof Access", status: "OFFLINE" as const, location: "Building B", fps: 0, resolution: "1920×1080" },
];
