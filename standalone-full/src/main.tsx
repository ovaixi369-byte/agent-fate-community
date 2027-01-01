import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { setInvalidate, startBridgeLoop } from "./runtime";
import "./theme.css";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
});
setInvalidate(() => {
  void queryClient.invalidateQueries();
});

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) throw new Error("missing root element");
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <div className="hatch-space-root" data-generated-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
startBridgeLoop();
