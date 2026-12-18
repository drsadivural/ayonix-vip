/**
 * How a job of the server's installer is going: signing in to the device,
 * checking it, installing (or removing) the agent, and for an install the
 * device coming online. With the install's own lines behind "Show details".
 */
import { useState } from "react";
import { Check, Circle, Loader2, X } from "lucide-react";
import type { InstallAction, InstallJob } from "@/hooks/useGateways";
import { installProblem } from "./helpers";

type Mark = "todo" | "doing" | "done" | "failed";

function Step({ mark, children, detail }: { mark: Mark; children: string; detail?: string | null }) {
  return (
    <li className="flex items-start gap-2.5 text-sm">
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

interface Props {
  action: InstallAction;
  host: string;
  /** The sign-in is under way (POST /device-installs has not answered yet). */
  starting: boolean;
  /** Why the sign-in or the device's checks failed. */
  startError: string | null;
  job: InstallJob | undefined;
  /** Say the device's SSH key once signed in (not in Modify, where it updates a device already added). */
  showHostKey?: boolean;
}

export function InstallProgress({ action, host, starting, startError, job, showHostKey = true }: Props) {
  const [details, setDetails] = useState(false);
  const signedIn = !!job;
  const failed = !!startError || job?.state === "failed";
  const finished = job?.state === "succeeded";
  const online = job?.gateway?.status === "ONLINE";
  const verb = action === "uninstall" ? "Remove the agent" : action === "update" ? "Update the agent" : "Install the agent";

  const signIn: Mark = signedIn ? "done" : startError ? "failed" : starting ? "doing" : "todo";
  const work: Mark = !signedIn ? "todo" : finished ? "done" : failed ? "failed" : "doing";
  const connect: Mark = online ? "done" : job?.kept_pairing ? "failed" : finished ? "doing" : "todo";
  const problem = installProblem(job, startError);

  return (
    <div className="space-y-3 rounded border border-border/40 bg-background/40 p-4" data-testid="install-progress">
      <ol className="space-y-2">
        <Step mark={signIn} detail={job?.device ? `${job.device.os}, ${job.device.arch}` : null}>
          {`Sign in to ${host} and check it`}
        </Step>
        <Step mark={work} detail={work === "doing" ? job?.step : null}>
          {verb}
        </Step>
        {action !== "uninstall" && (
          <Step mark={connect} detail={online && job?.gateway ? `${job.gateway.name}${job.gateway.version ? ` · v${job.gateway.version}` : ""}` : null}>
            Connect to this server
          </Step>
        )}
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
