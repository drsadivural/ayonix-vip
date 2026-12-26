/**
 * Masked faces: how many enrolment photos have their masked and visor-cut
 * versions (made by the engine, for matching faces in a mask or with a visor
 * or cap across the eyes; supabase/migrations/..._masked_faces.sql), and
 * preparing the rest. verification-api /prepare-variants does the work a few
 * photos per call (three engine passes each), so a gallery is prepared by
 * calling it again and again.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { callApi, isOfflineMode } from "@/lib/offlineMode";

export interface MaskedFacesStatus {
  /** whether the server's engine makes the versions */
  supported: boolean;
  /** enrolment templates of the server's engine */
  templates: number;
  /** of them, those that have their versions */
  prepared: number;
  /** still to try (those whose photo is gone or shows no usable face are tried once) */
  remaining: number;
}

interface PrepareResponse {
  supported?: boolean;
  done?: number;
  made?: number;
  failed?: number;
  remaining?: number;
  with_variants?: number;
  templates?: number;
}

function statusFrom(r: PrepareResponse): MaskedFacesStatus {
  return {
    supported: r.supported === true,
    templates: Number(r.templates) || 0,
    prepared: Number(r.with_variants) || 0,
    remaining: Number(r.remaining) || 0,
  };
}

async function prepareCall(tenantId: string, limit: number): Promise<PrepareResponse> {
  return (await callApi("/prepare-variants", {
    method: "POST",
    body: JSON.stringify({ tenant_id: tenantId, limit }),
  })) as PrepareResponse;
}

export function useMaskedFacesStatus(tenantId: string | null) {
  return useQuery({
    queryKey: ["masked-faces", tenantId],
    enabled: !!tenantId && !isOfflineMode,
    staleTime: 30_000,
    queryFn: async () => statusFrom(await prepareCall(tenantId!, 0)),
  });
}

/** Prepare the whole gallery, a few photos per call, reporting progress; stops when a call gets nothing done. */
export function usePrepareMaskedFaces(tenantId: string | null) {
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<MaskedFacesStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);

  const start = useCallback(async () => {
    if (!tenantId || running) return;
    stop.current = false;
    setRunning(true);
    setError(null);
    try {
      for (;;) {
        const r = await prepareCall(tenantId, 3);
        const status = statusFrom(r);
        setProgress(status);
        qc.setQueryData(["masked-faces", tenantId], status);
        if (!status.supported || status.remaining <= 0 || !(Number(r.done) > 0) || stop.current) break;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
      void qc.invalidateQueries({ queryKey: ["masked-faces", tenantId] });
    }
  }, [qc, running, tenantId]);

  const cancel = useCallback(() => {
    stop.current = true;
  }, []);

  return { start, cancel, running, progress, error };
}

/**
 * After an enrolment: make the new photos' versions in the background (the
 * newest photos come first). Nothing waits for it, and a failure only means
 * Settings will offer to prepare them later.
 */
export function prepareMaskedFacesSoon(tenantId: string | null | undefined, photos = 4): void {
  if (!tenantId || isOfflineMode) return;
  void prepareCall(tenantId, Math.max(1, Math.min(8, photos))).catch(() => undefined);
}
