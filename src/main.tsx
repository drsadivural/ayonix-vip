import { createRoot } from "react-dom/client";
import "./lib/cryptoPolyfill";
import App from "./App.tsx";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import "./index.css";

// The last resort: an error no page boundary caught (in the providers or the
// router) shows a message and a Reload button instead of an empty window.
createRoot(document.getElementById("root")!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>,
);
