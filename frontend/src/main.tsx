import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { ThemeProvider } from "./lib/theme";
import "./styles/tokens.css";
import "./styles/typography.css";
import "./styles/global.css";
import "./styles/redesign.css";
import "./styles/account.css";
import "./styles/settings.css";
import "./styles/pet.css";
import "./styles/agent.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 4000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </ThemeProvider>
  </React.StrictMode>,
);

// 入口就绪后收起 HTML 预加载器；认证等待由 React 的 BootLoader 沿用同款 VH 标志。
const preloader = document.getElementById("vh-preloader");
if (preloader) {
  window.requestAnimationFrame(() => {
    preloader.classList.add("is-done");
    window.setTimeout(() => preloader.remove(), 220);
  });
}
