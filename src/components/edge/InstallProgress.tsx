/**
 * How a job of the server's installer is going, step by step, with the
 * install's own lines behind "Show details".
 *
 * An update: connect to the device, sign in, update, and the update completed
 * once the device is back on its new version. An install or a removal: sign
 * in to the device and check it, install (or remove) the agent, and for an
 * install the device coming online.
 */
import { useEffect, useState } from "react";
import { Check, Circle, Loader2, X } from "lucide-react";
import type { InstallAction, InstallJob } from "@/hooks/useGateways";
import { UPDATE_REPORT_WAIT_MS, updatedDeviceBack } from "@/lib/deviceJobs";
import { installProblem } from "./helpers";
import { jobProgress, type JobStage } from "./jobProgress";

type Mark = "todo" | "doing" | "done" | "failed";

function Step({ mark, children, detail }: { mark: Mark; children: string; detail?: string | null }) {
  return (
    <li className="flex items-start gap-2.5 text-sm" data-state={mark}>
      <span className="mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center">
        {mark === "done" && <Check className="h-4 w-4 text-success" />}
        {mark === "doing" && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
        {mark === "failed" && <X className="h-4 w-4 text-destructive" />}
        {mark === "todo" && <Circle className="h-3 w-3 text-muted-foreground/50" />}
      </span>
      <span className="min-w-0">
        <span className={mark === "todo" ? "text-muted-foreground" : "text-foreground"}>{children}</span>
        {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
      </span>
    </li>
  );
}

/** A step's mark: done once the job is past it, at it now (or stopped there), or still to come. */
function markAt(step: JobStage, stage: JobStage, failed: boolean): Mark {
  if (stage > step) return "done";
  if (stage === step) return failed ? "failed" : "doing";
  return "todo";
}

/** The time now, again every `ms` while `ms` is given (for a wait that runs out). */
function useNow(ms: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (ms === null) return;
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

interface Props {
  action: InstallAction;
  host: string;
  /** Why the start was refused (the device's login or checks, or reaching it). */
  startError: string | null;
  job: InstallJob | null | undefined;
  /** Say the device's SSH key once signed in (not in Modify, where it updates a device already added). */
  showHostKey?: boolean;
  /** The server answered that it signed in and checked the device; by default, as the job says. */
  signedIn?: boolean;
  /** Where a refused start stopped, as the server says. */
  failedIn?: InstallJob["state"] | null;
  /** An update: the device's name, for "Connect to “name”". */
  deviceName?: string;
  /** An update: the agent version this server installs (the device is back once it runs it). */
  expectedVersion?: string | null;
}

export function InstallProgress({ action, host, startError, job, showHostKey = true, signedIn, failedIn, deviceName, expectedVersion }: Props) {
  const [details, setDetails] = useState(false);
  const { stage, failed } = jobProgress({ job, signedIn, startError, failedIn });

  // An update is complete when the device is back: online on its new version.
  const name = deviceName || host;
  const back = action === "update" && updatedDeviceBack(job, expectedVersion);
  const waiting = action === "update" && stage === 3 && !back;
  const now = useNow(waiting ? 5000 : null);
  const ended = job?.finished_at ? Date.parse(job.finished_at) : NaN;
  const late = waiting && Number.isFinite(ended) && now - ended > UPDATE_REPORT_WAIT_MS;
  const version = job?.gateway?.version ?? null;
  const wrongVersion = back && !!expectedVersion && !!version && version !== expectedVersion;

  let problem = installProblem(job, startError);
  if (!problem && late) {
    problem = `${name} has not reported since the update. Check that it is on, and its agent: sudo systemctl status ayonix-gateway`;
  }
  if (!problem && wrongVersion) problem = `${name} came back on agent ${version}, not ${expectedVersion}: update it again.`;

  let steps: { key: string; mark: Mark; label: string; detail?: string | null }[];
  if (action === "update") {
    const complete: Mark = stage < 3 ? "todo" : back ? (wrongVersion ? "failed" : "done") : late ? "failed" : "doing";
    steps = [
      { key: "connect", mark: markAt(0, stage, failed), label: `Connect to “${name}”`, detail: deviceName ? host : null },
      { key: "sign-in", mark: markAt(1, stage, failed), label: "Signing in", detail: job?.device ? `${job.device.os}, ${job.device.arch}` : null },
      { key: "update", mark: markAt(2, stage, failed), label: "Updating", detail: stage === 2 && !failed ? job?.step : null },
      {
        key: "complete",
        mark: complete,
        label: complete === "done" && version ? `Update completed (v${version})` : "Update completed",
        detail: complete === "doing" ? `Waiting for ${name} to restart on the new agent` : null,
      },
    ];
  } else {
    const online = job?.gateway?.status === "ONLINE";
    // Signing in covers reaching the device, its login and its checks.
    const signIn: Mark = stage > 1 ? "done" : failed ? "failed" : "doing";
    steps = [
      { key: "sign-in", mark: signIn, label: `Sign in to ${host} and check it`, detail: job?.device ? `${job.device.os}, ${job.device.arch}` : null },
      {
        key: "work",
        mark: markAt(2, stage, failed),
        label: action === "uninstall" ? "Remove the agent" : "Install the agent",
        detail: stage === 2 && !failed ? job?.step : null,
      },
    ];
    if (action === "install") {
      steps.push({
        key: "online",
        mark: online ? "done" : job?.kept_pairing ? "failed" : stage === 3 ? "doing" : "todo",
        label: "Connect to this server",
        detail: online && job?.gateway ? `${job.gateway.name}${job.gateway.version ? ` · v${job.gateway.version}` : ""}` : null,
      });
    }
  }

  return (
    <div className="space-y-3 rounded border border-border/40 bg-background/40 p-4" data-testid="install-progress">
      <ol className="space-y-2">
        {steps.map((s) => (
          <Step key={s.key} mark={s.mark} detail={s.detail}>
            {s.label}
          </Step>
        ))}
      </ol>

      {problem && (
        <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
          {problem}
        </p>
      )}
      {showHostKey && job?.host_key && (
        <p className="text-xs text-muted-foreground break-all">
          The device's SSH key is {job.host_key}; later sign-ins to it must meet the same key.
        </p>
      )}

      {job && job.log.length > 0 && (
        <div>
          <button type="button" onClick={() => setDetails(!details)} className="text-xs text-primary hover:underline">
            {details ? "Hide details" : "Show details"}
          </button>
          {details && (
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-background/70 p-3 font-mono text-xs text-muted-foreground">
              {job.log.join("\n")}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
