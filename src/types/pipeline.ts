// ─── Pipeline Configuration Types ───

export interface PipelineConfig {
  acquisition: AcquisitionConfig;
  detection: DetectionConfig;
  tracking: TrackingConfig;
  quality: QualityGateConfig;
  alignment: AlignmentConfig;
  embedding: EmbeddingConfig;
  template: TemplateConfig;
  matching: MatchingConfig;
  calibration: CalibrationConfig;
}

export interface AcquisitionConfig {
  fpsSampling: number; // 1–10
  deduplicateTrackIds: boolean;
  debounceMs: number;
}

export interface DetectionConfig {
  model: "retinaface" | "scrfd" | "yolo-face";
  modelVersion: string;
  confidenceThreshold: number; // 0–1
  minFaceSize: number; // px
  maxFacesPerFrame: number;
  landmarkType: "5-point" | "106-point";
}

export interface TrackingConfig {
  enabled: boolean;
  maxTrackletAge: number; // frames
  bestFrameStrategy: "quality" | "detection_score" | "hybrid";
  minTrackletLength: number;
}

export interface QualityGateConfig {
  enabled: boolean;
  minQualityScore: number; // 0–100
  maxYaw: number; // degrees
  maxPitch: number; // degrees
  maxRoll: number; // degrees
  maxBlur: number; // 0–1 (1 = fully blurred)
  minIllumination: number; // 0–1
  maxOcclusion: number; // 0–1
  minInterocularDistance: number; // px
  minCropMargin: number; // ratio
  rejectReasons: QualityRejectReason[];
}

export type QualityRejectReason =
  | "pose_yaw" | "pose_pitch" | "pose_roll"
  | "blur" | "illumination" | "occlusion"
  | "resolution" | "crop_margin" | "completeness";

export interface QualityAssessment {
  score: number; // 0–100
  yaw: number;
  pitch: number;
  roll: number;
  blur: number;
  illumination: number;
  occlusion: number;
  interocularDistance: number;
  cropMargin: number;
  passed: boolean;
  rejectReasons: QualityRejectReason[];
}

export interface AlignmentConfig {
  method: "landmark_affine" | "similarity_transform";
  outputSize: "112x112" | "160x160" | "224x224";
  photometricNormalization: boolean;
  deterministicMode: boolean;
}

export interface EmbeddingConfig {
  model: string; // e.g., "arcface-r100"
  modelVersion: string;
  modelHash: string;
  runtime: "onnx" | "tensorrt";
  device: "cpu" | "gpu";
  batchSize: number;
  embeddingDim: number; // e.g., 512
}

export interface TemplateConfig {
  minImages: number;
  maxImages: number;
  topKBestQuality: number;
  deduplicateSimilarThreshold: number; // cosine sim
  updatePolicy: "manual" | "auto_append" | "auto_replace";
}

export interface MatchingConfig {
  verification: VerificationConfig;
  identification: IdentificationConfig;
}

export interface VerificationConfig {
  similarityMetric: "cosine" | "euclidean";
  threshold: number;
  calibratedScoring: boolean;
}

export interface IdentificationConfig {
  topK: number;
  openSetThreshold: number;
  galleries: string[]; // gallery names
  similarityMetric: "cosine" | "euclidean";
}

export interface CalibrationConfig {
  riskPreset: "high_security" | "balanced" | "high_convenience";
  verificationThreshold: number;
  identificationThreshold: number;
  farTarget: number;
  frrTarget: number;
}

export const RISK_PRESETS: Record<CalibrationConfig["riskPreset"], { label: string; desc: string; verThresh: number; idThresh: number; far: number; frr: number }> = {
  high_security: { label: "High Security", desc: "Lower FAR, higher FRR — minimizes false accepts", verThresh: 0.72, idThresh: 0.68, far: 0.0001, frr: 0.05 },
  balanced: { label: "Balanced", desc: "Balanced FAR/FRR tradeoff for general use", verThresh: 0.62, idThresh: 0.55, far: 0.001, frr: 0.02 },
  high_convenience: { label: "High Convenience", desc: "Lower FRR, higher FAR — minimizes false rejects", verThresh: 0.50, idThresh: 0.42, far: 0.01, frr: 0.005 },
};

// ─── Model Management ───

export interface ModelInfo {
  id: string;
  name: string;
  version: string;
  hash: string;
  architecture: string;
  embeddingDim: number;
  trainingDataset: string;
  status: "active" | "staged" | "deprecated";
  deployedAt: string;
  metrics: { lfw: number; cfpFp: number; ageDb: number };
}

// ─── Evaluation Types ───

export interface EvaluationRun {
  id: string;
  name: string;
  status: "pending" | "running" | "completed" | "failed";
  createdAt: string;
  completedAt?: string;
  config: EvaluationRunConfig;
  results?: EvaluationResults;
}

export interface EvaluationRunConfig {
  datasetName: string;
  totalPairs: number;
  totalProbes: number;
  gallerySize: number;
  modelVersion: string;
  preprocessingConfig: string; // serialized hash
  detectionModel: string;
  alignmentVersion: string;
  inferenceDevice: string;
  tenantId: string;
  operatorId: string;
}

export interface EvaluationResults {
  verification: VerificationMetrics;
  identification: IdentificationMetrics;
}

export interface VerificationMetrics {
  eer: number;
  farAtFrr001: number;
  farAtFrr01: number;
  frrAtFar0001: number;
  frrAtFar001: number;
  auc: number;
  rocPoints: { far: number; tar: number }[];
  detPoints: { fpr: number; fnr: number }[];
}

export interface IdentificationMetrics {
  rank1: number;
  rank5: number;
  rank10: number;
  fnirAtFpir0001: number;
  fnirAtFpir001: number;
  cmc: { rank: number; rate: number }[];
}

// ─── Audit Types ───

export interface PipelineAuditRecord {
  eventId: string;
  tenantId: string;
  cameraId: string;
  timestamp: string;
  probeQuality: QualityAssessment;
  matchMode: "1:1" | "1:N";
  candidates: AuditCandidate[];
  decision: "match" | "no_match" | "unknown" | "rejected_quality";
  thresholdUsed: number;
  riskPreset: string;
  modelVersion: string;
  pipelineVersion: string;
  detectionModel: string;
  processingTimeMs: number;
}

export interface AuditCandidate {
  personId: string;
  personName: string;
  gallery: string;
  similarity: number;
  calibratedScore: number;
  rank: number;
}

// ─── Index Management ───

export interface IndexStatus {
  totalIdentities: number;
  totalEmbeddings: number;
  indexVersion: string;
  lastRebuilt: string;
  health: IndexHealthCheck;
}

export interface IndexHealthCheck {
  missingEmbeddings: number;
  duplicateTemplates: number;
  staleTemplates: number;
  orphanedEmbeddings: number;
  status: "healthy" | "warning" | "error";
}
