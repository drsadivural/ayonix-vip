/**
 * The recognition engine a server runs, and what the console calls it.
 *
 * Display only: matching never looks at these names. The server reports the
 * engine two ways: verification-api's /provider-status passes on
 * `engine: { name, model_version, dim, state }`, and the inference server's
 * own /health (read directly by on-premise builds) has
 * `recognition: { engine, id, dim, state }`. Both read the same here.
 */

export interface EngineInfo {
  /** The engine's own name: "ayonix", or the interim engine's name. */
  name: string;
  /** The template version it writes ("ayonix-frs-003"), when it says. */
  modelVersion: string | null;
  /** The length of its embeddings, when it says. */
  dim: number | null;
}

export function parseEngineInfo(raw: unknown): EngineInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name : typeof r.engine === "string" ? r.engine : null;
  if (!name || name === "not_started") return null;
  const version = typeof r.model_version === "string" ? r.model_version : typeof r.id === "string" ? r.id : null;
  const dim = typeof r.dim === "number" && Number.isFinite(r.dim) && r.dim > 0 ? r.dim : null;
  return { name, modelVersion: name === "ayonix" ? version : null, dim };
}

/**
 * The engine's name as the console shows it. Only the Ayonix engine is named;
 * any other one the server runs is "Face engine", and a hosted (cloud)
 * backend is "Hosted engine".
 */
export function engineLabel(engine: EngineInfo | null | undefined, provider?: string): string {
  if (engine?.name === "ayonix") return "Ayonix FRS";
  switch (provider) {
    case "fastapi":
      return "Face engine";
    case "disabled":
      return "No engine";
    case undefined:
    case "checking":
      return "Checking…";
    default:
      return "Hosted engine";
  }
}

/** The label plus the template version, for status lines with room for it. */
export function engineDescription(engine: EngineInfo | null | undefined, provider?: string): string {
  const label = engineLabel(engine, provider);
  return engine?.modelVersion ? `${label} · ${engine.modelVersion}` : label;
}
