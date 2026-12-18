import { createRoot } from "react-dom/client";
import "./lib/cryptoPolyfill";
import App from "./App.tsx";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
// The console's fonts, served by this server (no Google Fonts: it runs offline).
import "@fontsource/inter/300.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/montserrat/400.css";
import "@fontsource/montserrat/500.css";
import "@fontsource/montserrat/600.css";
import "@fontsource/montserrat/700.css";
import "@fontsource/montserrat/600-italic.css";
import "@fontsource/cormorant-garamond/300.css";
import "@fontsource/cormorant-garamond/400.css";
import "@fontsource/cormorant-garamond/500.css";
import "@fontsource/cormorant-garamond/600.css";
import "@fontsource/cormorant-garamond/700.css";
import "./index.css";

// The last resort: an error no page boundary caught (in the providers or the
// router) shows a message and a Reload button instead of an empty window.
createRoot(document.getElementById("root")!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>,
);
