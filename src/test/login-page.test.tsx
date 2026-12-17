/**
 * The sign-in page from the design: "Remember me", the password reset link,
 * single sign-on, the language switch, and the page the reset link opens.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiError } from "@supabase/supabase-js";

const auth = vi.hoisted(() => ({
  login: vi.fn(),
  session: null as null | { user: { id: string } },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ login: auth.login, signup: vi.fn(), session: auth.session, loading: false }),
}));
const client = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
  signInWithSSO: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn() }, auth: client },
}));

import LoginPage from "@/pages/LoginPage";
import ResetPasswordPage from "@/pages/ResetPasswordPage";
import { I18nProvider } from "@/contexts/I18nContext";
import { authStorage, rememberedChoice, setRememberMe } from "@/lib/rememberMe";
import en from "@/locales/en";
import ja from "@/locales/ja";

const SESSION_KEY = "sb-test-auth-token";

function clearBrowserSession() {
  document.cookie = "ayonix_browser_session=; Max-Age=0; Path=/";
}

function renderPage(page: JSX.Element) {
  return render(
    <I18nProvider>
      <MemoryRouter>{page}</MemoryRouter>
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  clearBrowserSession();
  auth.login.mockReset().mockResolvedValue({});
  auth.session = null;
  Object.values(client).forEach((fn) => fn.mockReset());
});
afterEach(() => clearBrowserSession());

describe("remember me", () => {
  it("keeps a stored session when no choice was ever made, as before", () => {
    localStorage.setItem(SESSION_KEY, "session");
    expect(rememberedChoice()).toBeNull();
    expect(authStorage.getItem(SESSION_KEY)).toBe("session");
  });

  it("keeps a session that is not remembered while the browser stays open", () => {
    setRememberMe(false);
    authStorage.setItem(SESSION_KEY, "session");
    expect(authStorage.getItem(SESSION_KEY)).toBe("session");
  });

  it("drops a session that is not remembered once the browser was closed", () => {
    setRememberMe(false);
    authStorage.setItem(SESSION_KEY, "session");
    clearBrowserSession(); // what closing the browser does to the cookie
    expect(authStorage.getItem(SESSION_KEY)).toBeNull();
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it("keeps a remembered session after the browser was closed", () => {
    setRememberMe(true);
    authStorage.setItem(SESSION_KEY, "session");
    clearBrowserSession();
    expect(authStorage.getItem(SESSION_KEY)).toBe("session");
  });

  it("records the box's state with the sign-in, and starts from the last choice", async () => {
    renderPage(<LoginPage />);
    const box = screen.getByRole("checkbox", { name: en["login.remember"] });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    fireEvent.change(screen.getByLabelText(en["login.email"]), { target: { value: "op@example.com" } });
    fireEvent.change(screen.getByLabelText(en["login.password"]), { target: { value: "secret" } });
    fireEvent.submit(document.querySelector("form")!);
    await waitFor(() => expect(auth.login).toHaveBeenCalledWith("op@example.com", "secret"));
    expect(rememberedChoice()).toBe(true);

    renderPage(<LoginPage />);
    expect(screen.getAllByRole("checkbox", { name: en["login.remember"] }).at(-1)).toBeChecked();
  });
});

describe("forgot password", () => {
  const ask = (email: string) => {
    renderPage(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: en["login.forgot"] }));
    fireEvent.change(screen.getByLabelText(en["login.email"]), { target: { value: email } });
    fireEvent.submit(document.querySelector("form")!);
  };

  it("sends a link that comes back to the page for a new password", async () => {
    client.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    ask("op@example.com");
    await waitFor(() =>
      expect(screen.getByText(en["login.linkSent"].replace("{email}", "op@example.com"))).toBeInTheDocument(),
    );
    expect(client.resetPasswordForEmail).toHaveBeenCalledWith("op@example.com", {
      redirectTo: `${window.location.origin}/reset-password`,
    });
  });

  it("says so when the server cannot send email", async () => {
    client.resetPasswordForEmail.mockResolvedValue({
      data: null,
      error: new AuthApiError("Error sending recovery email", 500, "unexpected_failure"),
    });
    ask("op@example.com");
    await waitFor(() => expect(screen.getByText(en["login.noEmail"])).toBeInTheDocument());
  });

  it("goes back to signing in", () => {
    renderPage(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: en["login.forgot"] }));
    fireEvent.click(screen.getByRole("button", { name: en["login.backToSignIn"] }));
    expect(screen.getByRole("heading", { name: en["login.welcome"] })).toBeInTheDocument();
  });
});

describe("single sign-on", () => {
  const ssoWith = (email: string) => {
    renderPage(<LoginPage />);
    fireEvent.click(screen.getByRole("button", { name: en["login.sso"] }));
    fireEvent.change(screen.getByLabelText(en["login.workEmail"]), { target: { value: email } });
    fireEvent.submit(document.querySelector("form")!);
  };

  it("asks for the provider of the email's domain", async () => {
    client.signInWithSSO.mockResolvedValue({ data: null, error: new AuthApiError("SAML 2.0 is disabled", 404, "saml_provider_disabled") });
    ssoWith("Op@Example.COM");
    await waitFor(() => expect(client.signInWithSSO).toHaveBeenCalled());
    expect(client.signInWithSSO.mock.calls[0][0]).toMatchObject({ domain: "example.com" });
    expect(await screen.findByText(en["login.ssoOff"])).toBeInTheDocument();
  });

  it("names the domain that has no provider", async () => {
    client.signInWithSSO.mockResolvedValue({
      data: null,
      error: new AuthApiError("No SSO provider assigned for this domain", 404, "sso_provider_not_found"),
    });
    ssoWith("op@example.com");
    expect(await screen.findByText(en["login.ssoNoProvider"].replace("{domain}", "example.com"))).toBeInTheDocument();
  });
});

describe("the header", () => {
  it("switches the page to Japanese", () => {
    renderPage(<LoginPage />);
    expect(screen.getByRole("heading", { name: en["login.welcome"] })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "日本語" }));
    expect(screen.getByRole("heading", { name: ja["login.welcome"] })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "日本語" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the product's name and a theme switch", () => {
    renderPage(<LoginPage />);
    expect(screen.getByText("Ayonix-APS V2.0")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: en["login.themeDark"] })).toBeInTheDocument();
  });
});

describe("the page a reset link opens", () => {
  it("says the link is no good when it did not sign anyone in", () => {
    renderPage(<ResetPasswordPage />);
    expect(screen.getByText(en["login.resetExpired"])).toBeInTheDocument();
  });

  it("checks the two passwords match, then saves the new one", async () => {
    auth.session = { user: { id: "u1" } };
    client.updateUser.mockResolvedValue({ data: {}, error: null });
    renderPage(<ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText(en["login.newPassword"]), { target: { value: "new-secret" } });
    fireEvent.change(screen.getByLabelText(en["login.confirmPassword"]), { target: { value: "other" } });
    fireEvent.submit(document.querySelector("form")!);
    expect(await screen.findByText(en["login.mismatch"])).toBeInTheDocument();
    expect(client.updateUser).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(en["login.confirmPassword"]), { target: { value: "new-secret" } });
    fireEvent.submit(document.querySelector("form")!);
    expect(await screen.findByText(en["login.passwordSaved"])).toBeInTheDocument();
    expect(client.updateUser).toHaveBeenCalledWith({ password: "new-secret" });
  });
});
