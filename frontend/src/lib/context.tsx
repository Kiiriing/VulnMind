import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, clearToken, getToken, setToken } from "../api/client";
import type { HealthInfo, User } from "../api/types";

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  logout: () => void;
  updateProfile: (payload: { name?: string; avatar?: string }) => Promise<User>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  login: async () => {
    throw new Error("AuthProvider missing");
  },
  logout: () => undefined,
  updateProfile: async () => {
    throw new Error("AuthProvider missing");
  },
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const load = async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const me = await api.me();
          if (!cancelled) setUser(me);
          return;
        } catch (err) {
          // 只有明确的 401 才说明凭证失效；网络抖动或服务端临时错误不应清除令牌。
          if (err instanceof ApiError && err.status === 401) {
            clearToken();
            return;
          }
          if (attempt === 0) {
            await new Promise((resolve) => window.setTimeout(resolve, 600));
          }
        }
      }
    };
    load().finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const result = await api.login(email, password);
    // 切换账户前清空全部查询缓存，避免短暂显示上一个账户的数据。
    queryClient.clear();
    setToken(result.token);
    setUser(result.user);
    return result.user;
  }, [queryClient]);

  const logout = useCallback(() => {
    clearToken();
    queryClient.clear();
    setUser(null);
  }, [queryClient]);

  const updateProfile = useCallback(async (payload: { name?: string; avatar?: string }) => {
    const updated = await api.updateProfile(payload);
    setUser(updated);
    return updated;
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, logout, updateProfile }),
    [user, loading, login, logout, updateProfile],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

type ToastKind = "info" | "success" | "error";
interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

const ToastContext = createContext<{ push: (message: string, kind?: ToastKind) => void }>({
  push: () => undefined,
});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const push = useCallback((message: string, kind: ToastKind = "info") => {
    const id = Date.now() + Math.random();
    if (kind === "error") {
      try {
        window.dispatchEvent(new Event("vh:pet-error"));
      } catch {
        // ignore
      }
    }
    setItems((current) => [...current, { id, message, kind }]);
    window.setTimeout(() => {
      setItems((current) => current.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const value = useMemo(() => ({ push }), [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-wrap">
        {items.map((item) => (
          <div key={item.id} className={`toast ${item.kind}`}>
            {item.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

interface HealthState {
  health: HealthInfo | null;
}

export function useHealth(): HealthState {
  // 健康状态全局共享缓存：多个页面/组件同时调用只发一次请求，避免每次切页重复探测。
  const query = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  return { health: query.data ?? null };
}
