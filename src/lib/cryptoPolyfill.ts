import { fallbackUUID } from "@/lib/uuid";

const currentCrypto: Crypto | undefined =
  typeof globalThis !== "undefined" ? globalThis.crypto : undefined;

if (currentCrypto && typeof currentCrypto.randomUUID !== "function") {
  try {
    Object.defineProperty(currentCrypto, "randomUUID", {
      value: () => fallbackUUID(currentCrypto),
      configurable: true,
    });
  } catch {
    // Some embedded browsers lock Crypto; direct callers still use safeUUID().
  }
}