/**
 * The console no longer goes blank when a page fails.
 *
 * A tab left open across a deploy asked for page scripts that no longer
 * existed; the import failed and React, with no error boundary anywhere,
 * unmounted everything. These pin the two halves of the fix: lazyPage()
 * reloads once for a new build, and the error boundaries show a message
 * (never an empty window) for anything else, without looping.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { MemoryRouter, Link, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary, PageErrorBoundary } from "@/components/AppErrorBoundary";
import { isStaleBuildError, lazyPage, pageReload } from "@/lib/lazyPage";

const CHROME = new TypeError("Failed to fetch dynamically imported module: https://frs.ayonix.com/assets/Onboarding-D5wmjpOA.js");

let reload: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  sessionStorage.clear();
  reload = vi.spyOn(pageReload, "reload").mockImplementation(() => {});
  // React logs every caught render error; the boundary logs it again.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

function renderPage(Page: React.ComponentType) {
  return render(
    <AppErrorBoundary>
      <Suspense fallback={<p>loading page</p>}>
        <Page />
      </Suspense>
    </AppErrorBoundary>,
  );
}

describe("recognising a page script that is gone", () => {
  it.each([
    ["Chrome", CHROME.message],
    ["Firefox", "error loading dynamically imported module: https://frs.ayonix.com/assets/Cameras-x.js"],
    ["Safari", "Importing a module script failed."],
    ["a page's stylesheet", "Unable to preload CSS for /assets/Dashboard-x.css"],
  ])("%s", (_, message) => {
    expect(isStaleBuildError(new Error(message))).toBe(true);
  });

  it("and not an ordinary bug", () => {
    expect(isStaleBuildError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
  });
});

describe("a tab left open across a deploy", () => {
  it("reloads once for the new build, showing the loading state meanwhile", async () => {
    renderPage(lazyPage(() => Promise.reject(CHROME)));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("loading page")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so instead of reloading again when the script is still missing after that reload", async () => {
    renderPage(lazyPage(() => Promise.reject(CHROME)));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);

    // The reload happened; the new page fails the same way at once.
    renderPage(lazyPage(() => Promise.reject(CHROME)));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("The console was updated");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });

  it("does not reload when it cannot remember having reloaded, so it can never loop", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    renderPage(lazyPage(() => Promise.reject(CHROME)));
    await flush();
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("The console was updated");
  });
});

describe("any other failure", () => {
  it("shows what went wrong instead of an empty window, and does not reload", async () => {
    const Broken = () => {
      throw new TypeError("Cannot read properties of undefined (reading 'map')");
    };
    renderPage(Broken);
    await flush();
    expect(reload).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This page could not be shown");
    expect(alert).toHaveTextContent("reading 'map'");
  });

  it("a page's error clears when the operator moves to another page", async () => {
    const Broken = () => {
      throw new Error("boom");
    };
    render(
      <MemoryRouter initialEntries={["/broken"]}>
        <Link to="/fine">elsewhere</Link>
        <PageErrorBoundary>
          <Routes>
            <Route path="/broken" element={<Broken />} />
            <Route path="/fine" element={<p>the other page</p>} />
          </Routes>
        </PageErrorBoundary>
      </MemoryRouter>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
    expect(screen.getByRole("link", { name: "Go to the dashboard" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("elsewhere"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("the other page")).toBeInTheDocument();
  });
});
