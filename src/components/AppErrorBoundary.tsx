import { Component, type ErrorInfo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { isStaleBuildError, reloadForNewBuild } from "@/lib/lazyPage";

interface Props {
  children: ReactNode;
  /** The error clears when this changes: a page boundary passes the path. */
  resetKey?: string;
  /** "page" keeps the sidebar and offers the dashboard; "app" is the last resort. */
  variant?: "page" | "app";
}

interface State {
  error: Error | null;
}

/**
 * What the operator sees when a page throws, instead of an empty window.
 *
 * Without one, React unmounts everything on an uncaught render error, so any
 * failure (a page's script that will not load, a bad API response a page did
 * not expect) left the console blank with nothing to say why or what to do.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ayonix] page failed to render:", error, info.componentStack);
    // lazyPage() reloads for a new build on its own; this covers a stale
    // script loaded any other way. It does nothing again within a minute.
    if (isStaleBuildError(error)) reloadForNewBuild();
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const stale = isStaleBuildError(error);
    const page = this.props.variant === "page";
    return (
      <div
        role="alert"
        className={`flex items-center justify-center bg-background text-foreground p-8 ${page ? "min-h-[60vh]" : "min-h-screen"}`}
      >
        <div className="max-w-lg space-y-4 text-center">
          <h1 className="text-2xl font-display">
            {stale ? "The console was updated" : "This page could not be shown"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {stale
              ? "A newer version was published while this window was open. Reload to continue with it."
              : "Something went wrong while showing this page. Reloading usually fixes it; if it keeps happening, send the details below to support."}
          </p>
          {!stale && (
            <pre className="text-xs text-left whitespace-pre-wrap break-words rounded border border-border bg-muted p-3 text-muted-foreground">
              {error.message || String(error)}
            </pre>
          )}
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary/90"
            >
              Reload
            </button>
            {page && (
              <a href="/" className="rounded border border-border px-4 py-2 text-sm hover:bg-accent">
                Go to the dashboard
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }
}

/** A boundary for one page: the rest of the console stays usable, and moving to another page clears it. */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <AppErrorBoundary variant="page" resetKey={pathname}>
      {children}
    </AppErrorBoundary>
  );
}
