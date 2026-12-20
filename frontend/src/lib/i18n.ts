import { DICTIONARY } from "./i18n-dictionary";

type UiLanguage = "zh" | "en";

let runtimeLanguage: UiLanguage = "zh";

/** 账户上下文在语言变化时同步，供非 Hook 工具函数读取当前语言。 */
export function setRuntimeLanguage(language: UiLanguage) {
  runtimeLanguage = language;
}

export function getRuntimeLanguage(): UiLanguage {
  return runtimeLanguage;
}

export function translate(
  key: string,
  vars?: Record<string, string | number>,
  language: UiLanguage = runtimeLanguage,
): string {
  const table = DICTIONARY[language] ?? DICTIONARY.zh;
  const template = table[key] ?? DICTIONARY.zh[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}
