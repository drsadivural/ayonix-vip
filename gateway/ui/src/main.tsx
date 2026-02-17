import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "sonner";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
      <Toaster
        position="bottom-right"
        toastOptions={{
          style: {
            background: "hsl(0 0% 10%)",
            border: "1px solid hsl(0 0% 16%)",
            color: "hsl(0 0% 90%)",
          },
        }}
      />
    </BrowserRouter>
  </React.StrictMode>
);
