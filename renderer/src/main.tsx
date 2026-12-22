import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBridge } from "./bridge";
import "./styles/globals.css";

const rootElement = document.getElementById("root");

function renderFatal(error: unknown, retry: () => void): void {
  const root = rootElement;
  if (root === null) return;
  const panel = document.createElement("div");
  panel.dataset.testid = "bridge-fatal";
  panel.setAttribute("role", "alert");
  panel.style.cssText =
    "display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;font-family:system-ui,sans-serif;background:#f3f4f7;color:#0f172a";

  const card = document.createElement("div");
  card.style.cssText =
    "max-width:32rem;width:100%;padding:24px;border-radius:12px;background:#fff;border:1px solid #d2d2d7";

  const title = document.createElement("h1");
  title.textContent = "Ultra Ralph could not start";
  title.style.cssText = "margin:0 0 8px;font-size:18px;font-weight:600";

  const detail = document.createElement("p");
  detail.textContent =
    error instanceof Error && error.message.trim() !== "" ? error.message : "The bridge failed to initialize.";
  detail.style.cssText = "margin:0 0 16px;font-size:13px;line-height:1.5;color:#6e6e73;word-break:break-word";

  const button = document.createElement("button");
  button.type = "button";
  button.dataset.testid = "bridge-retry";
  button.textContent = "Retry";
  button.style.cssText =
    "padding:8px 14px;border-radius:8px;border:1px solid #1e3a5f;background:#1e3a5f;color:#fff;font-size:13px;cursor:pointer";
  button.addEventListener("click", () => {
    root.replaceChildren();
    retry();
  });

  card.append(title, detail, button);
  panel.append(card);
  root.replaceChildren(panel);
}

async function boot(): Promise<void> {
  if (rootElement === null) return;
  try {
    const bridge = await createBridge();
    // Assign before loading app modules: stores read window.ultra.flags at
    // module evaluation time (e.g. the test bridge in run-store.ts).
    window.ultra = bridge;
    const { App } = await import("./app/app");
    createRoot(rootElement).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  } catch (error) {
    console.error("[boot] bridge initialization failed:", error);
    renderFatal(error, () => {
      void boot();
    });
  }
}

void boot();
