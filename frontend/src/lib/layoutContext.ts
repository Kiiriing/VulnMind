import { createContext, useContext } from "react";

export type AgentBusyState = {
  sessionId: string;
  busy: boolean;
};

interface LayoutContextValue {
  sidebarWidth: number;
  /** 页面可覆盖移动端壳层顶栏标题（如 Agent 当前会话标题）。 */
  mobileTitle?: string | null;
  setMobileTitle?: (title: string | null) => void;
  /** Agent 当前会话是否正在提交、上传、执行或停止，供侧栏禁用删除。 */
  agentBusy?: AgentBusyState | null;
  setAgentBusy?: (state: AgentBusyState | null) => void;
}

export const LayoutContext = createContext<LayoutContextValue>({
  sidebarWidth: 236,
});

export function useLayoutContext(): LayoutContextValue {
  return useContext(LayoutContext);
}
