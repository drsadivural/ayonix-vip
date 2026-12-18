/**
 * The server's device jobs (deploy/tencent/installer), as the console starts
 * and follows them: adding a device by its login, updating its agent,
 * removing it. Apart from useGateways.ts, which the console loads at its
 * start: these are wanted only where devices are added or changed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTenant } from "@/contexts/TenantContext";
import { ApiError, api, type InstallJob, type InstallRequest, type InstallStart } from "@/hooks/useGateways";
import { UPDATE_REPORT_WAIT_MS, updatedDeviceBack } from "@/lib/deviceJobs";

/** Signs in to the device and starts the job; refusals (wrong password, ...) come back as ApiError. */
export function useStartDeviceInstall() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useMutation({
    mutationFn: (req: InstallRequest) =>
      api("/device-installs", { method: "POST", body: JSON.stringify({ tenant_id: tenantId, ...req }) }) as Promise<InstallStart>,
  });
}

/**
 * Follows a job to its end, and an install until its device is online; with
 * `update`, until the updated device is back (or UPDATE_REPORT_WAIT_MS has
 * passed). A job not there yet (the server is still starting it) reads as null.
 */
export function useDeviceInstall(
  jobId: string | null,
  pairingId: string | null,
  update?: { expected?: string | null },
) {
  const qc = useQueryClient();
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.id ?? "";
  return useQuery({
    queryKey: ["device-install", jobId],
    queryFn: async (): Promise<InstallJob | null> => {
      let job: InstallJob;
      try {
        job = (await api(
          `/device-installs/${jobId}?tenant_id=${tenantId}${pairingId ? `&pairing_id=${pairingId}` : ""}`,
        )) as InstallJob;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
      // The device list, when the job or its device changed.
      const before = qc.getQueryData<InstallJob | null>(["device-install", jobId]);
      const changed = !before || before.state !== job.state || before.gateway?.status !== job.gateway?.status ||
        before.gateway?.version !== job.gateway?.version || before.gateway?.last_seen_at !== job.gateway?.last_seen_at;
      if ((job.state === "succeeded" || job.gateway) && changed) qc.invalidateQueries({ queryKey: ["gateways", tenantId] });
      return job;
    },
    enabled: !!jobId && !!tenantId,
    refetchInterval: (query) => {
      const job = query.state.data;
      // Starting, and signing in: often, to show each step as it comes.
      if (!job) return 700;
      if (job.state === "failed" || job.kept_pairing) return false;
      if (job.state === "succeeded") {
        if (update) {
          const ended = job.finished_at ? Date.parse(job.finished_at) : NaN;
          const late = Number.isFinite(ended) && Date.now() - ended > UPDATE_REPORT_WAIT_MS;
          return updatedDeviceBack(job, update.expected) || late ? false : 2000;
        }
        if (!pairingId || job.gateway?.status === "ONLINE") return false;
      }
      return job.state === "installing" || job.state === "uninstalling" || job.state === "succeeded" ? 1500 : 700;
    },
  });
}
