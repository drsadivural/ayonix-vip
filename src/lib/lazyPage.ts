/**
 * Pages loaded on demand that survive a deploy.
 *
 * Each page is its own script file, named after a hash of its contents, and a
 * deploy replaces them all. A tab opened before the deploy still asks for the
 * old names when it moves to a page it has not shown yet — and the console is
 * meant to stay open for hours (Verification keeps its camera running). The
 * old file is gone; Cloudflare Pages answers with index.html instead, which
 * the browser refuses to run, and React was left with nothing on screen.
 *
 * lazyPage() is React's lazy() plus one recovery: when the page's script
 * fails to load, reload once, which picks up the new build. Verification
 * turns its camera back on by itself after a reload (lib/verificationSession).
 * If the script still fails right after that reload, it is genuinely broken
 * rather than replaced, so the error goes on to the error boundary
 * (components/AppErrorBoundary), which says so instead of reloading forever.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from "react";

const RELOADED_AT_KEY = "ayonix.reloadedForNewBuild";
/** A second failure this soon after reloading is not a deploy. */
const RELOAD_WINDOW_MS = 60_000;

/** How each browser reports a module script that would not load. */
const STALE_BUILD_MESSAGES = [
  /Failed to fetch dynamically imported module/i, // Chrome, Edge
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS/i, // Vite, a page's stylesheet
];

export function isStaleBuildError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return STALE_BUILD_MESSAGES.some((pattern) => pattern.test(message));
}

/** Indirection so tests can watch the reload; jsdom cannot perform one. */
export const pageReload = {
  reload: () => window.location.reload(),
};

/**
 * Reloads the page to pick up a new build, unless it already did so within
 * the last minute (then the file is missing for some other reason) or
 * sessionStorage is unavailable (then it cannot tell, and a reload loop is
 * worse than an error message). Returns whether it reloaded.
 */
export function reloadForNewBuild(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT_KEY) || 0);
    if (Date.now() - last < RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  } catch {
    return false;
  }
  pageReload.reload();
  return true;
}

export function lazyPage<T extends ComponentType<object>>(
  load: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (isStaleBuildError(error) && reloadForNewBuild()) {
        // Keep the loading state up until the reload replaces the page.
        return new Promise<never>(() => {});
      }
      throw error;
    }),
  );
}
