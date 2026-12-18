/**
 * The update icon of a connected device: shown when the device runs an older
 * agent than this server has. Clicking it updates the device: it installs
 * this server's agent again and restarts, with its pairing and cameras kept.
 * The icon spins until the device reports the new version.
 *
 * An agent too old to update itself is updated once with the device's
 * password: the click opens Modify → Update the agent (onNeedsPassword, or
 * the Gateways page). For administrators only: others never see it.
 */
import type { MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { CircleArrowUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, useAgentRelease, useAgentUpdate, useAgentUpdatePending, type Gateway } from "@/hooks/useGateways";
import { agentUpdateView } from "@/lib/agentUpdate";

interface Props {
  device: Gateway;
  /** Also say it in words, beside the icon. */
  showLabel?: boolean;
  /** Where an agent that cannot update itself is updated with its password; by default, the Gateways page. */
  onNeedsPassword?: (device: Gateway) => void;
  className?: string;
}

/** Beside a name, in words: a small chip; elsewhere just the icon. */
const CHIP = "rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-xs hover:bg-primary/10";

export function AgentUpdateButton({ device, showLabel = false, onNeedsPassword, className = "" }: Props) {
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { data: release } = useAgentRelease();
  const pending = useAgentUpdatePending();
  const update = useAgentUpdate();
  if (!hasPermission("manage_settings")) return null;
  const view = agentUpdateView(device, release?.agent, pending[device.id]);
  if (view.kind === "none") return null;

  if (view.kind === "updating" || update.isPending) {
    const step = view.kind === "updating" ? view.step : "Asking the device";
    return (
      <span
        role="status"
        aria-label={`Updating ${device.name} to agent ${view.to}`}
        title={`Updating ${device.name} to agent ${view.to}: ${step}…`}
        className={`inline-flex flex-shrink-0 items-center gap-1 text-primary ${showLabel ? CHIP : "p-0.5"} ${className}`}
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {showLabel && <span>Updating to {view.to}…</span>}
      </span>
    );
  }

  const withPassword = () => {
    toast.info(
      `${device.name}'s agent${view.from ? ` (${view.from})` : ""} cannot update itself yet: update it once with its password. After that, the update button is enough.`,
    );
    if (onNeedsPassword) onNeedsPassword(device);
    else navigate(`/gateway?device=${device.id}&update=1`);
  };

  const click = (e: MouseEvent) => {
    e.stopPropagation();
    if (!view.selfUpdate) {
      withPassword();
      return;
    }
    update.mutate(
      { id: device.id, version: view.to },
      {
        onSuccess: () => toast.success(`Updating ${device.name} to agent ${view.to}: its cameras pause for a minute or two while it restarts.`),
        onError: (err) => {
          if (err instanceof ApiError && err.data?.needs_password) withPassword();
          else toast.error(err.message);
        },
      },
    );
  };

  const from = view.from ? `${view.from} → ${view.to}` : view.to;
  const title = view.failed
    ? `The last update of ${device.name} did not work: ${view.failed}. Click to try again (agent ${from}).`
    : view.selfUpdate
      ? `Update available: agent ${from}. Click to update ${device.name}; its cameras pause for a minute or two while it restarts.`
      : `Update available: agent ${from}. This agent is updated with the device's password the first time: click to do it.`;

  return (
    <button
      type="button"
      onClick={click}
      aria-label={view.failed ? `Try the update of ${device.name} again` : `Update ${device.name} to agent ${view.to}`}
      title={title}
      data-testid={`agent-update-${device.id}`}
      className={`inline-flex flex-shrink-0 items-center gap-1 text-primary ${showLabel ? CHIP : "rounded p-0.5 hover:bg-accent"} ${className}`}
    >
      <span className="relative inline-flex">
        <CircleArrowUp className="h-3.5 w-3.5" strokeWidth={2} />
        <span
          aria-hidden="true"
          className={`absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-background ${view.failed ? "bg-destructive" : "bg-warning"}`}
        />
      </span>
      {showLabel && <span>{view.failed ? "Update again" : `Update to ${view.to}`}</span>}
    </button>
  );
}
