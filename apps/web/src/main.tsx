import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "@apex/ui/tokens.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
      console.error("Unable to register the offline app shell.", error);
    });
  });
}
