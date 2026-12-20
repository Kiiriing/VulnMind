import { useMemo } from "react";
import { useAccount } from "../lib/account";
import { parseUnifiedDiffText } from "../lib/diff";

interface DiffViewProps {
  text: string;
  maxHeight?: number;
  /** 双列模式同时展示旧文件与新文件行号，用于 Agent 文件变更预览。 */
  dualLineNumbers?: boolean;
  className?: string;
}

export function DiffView({ text, maxHeight, dualLineNumbers = false, className }: DiffViewProps) {
  const { t } = useAccount();
  const parsed = useMemo(() => parseUnifiedDiffText(text), [text]);
  const rows = parsed.rows;
  return (
    <div
      className={`diff-block${dualLineNumbers ? " diff-block--dual" : ""}${className ? ` ${className}` : ""}`}
      style={maxHeight ? { maxHeight } : undefined}
      role="group"
      aria-label={t("diff.aria")}
      tabIndex={0}
    >
      {rows.map((row, index) => (
        <div key={index} className={`diff-line diff-line--${row.kind}`} data-kind={row.kind}>
          {dualLineNumbers ? (
            <>
              <span className="diff-ln diff-ln--old" aria-hidden="true">
                {row.oldNo}
              </span>
              <span className="diff-ln diff-ln--new" aria-hidden="true">
                {row.newNo}
              </span>
            </>
          ) : (
            <span className="diff-ln" aria-hidden="true">
              {row.kind === "del" ? row.oldNo : row.newNo}
            </span>
          )}
          <span className="diff-sign" aria-hidden="true">
            {row.kind === "add" || row.kind === "del" ? row.sign : ""}
          </span>
          <code className="diff-code">{row.code || " "}</code>
        </div>
      ))}
      {parsed.incomplete ? (
        <div className="diff-line diff-line--meta" role="status">
          <span className="diff-ln" aria-hidden="true" />
          <span className="diff-sign" aria-hidden="true" />
          <code className="diff-code">{t("diff.line_numbers_incomplete")}</code>
        </div>
      ) : null}
    </div>
  );
}
