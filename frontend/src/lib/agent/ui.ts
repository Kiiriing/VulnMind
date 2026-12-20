export interface UiBag {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

/** 会话内的展开/收起等纯展示状态，不触发业务请求，按会话与轮次保存。 */
export function createUiBag(): UiBag {
  const store: Record<string, unknown> = {};
  return {
    get<T>(key: string, fallback: T): T {
      return key in store ? (store[key] as T) : fallback;
    },
    set(key: string, value: unknown) {
      store[key] = value;
    },
  };
}
