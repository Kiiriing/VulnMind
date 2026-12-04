import { useEffect } from "react";

/**
 * 把表头文字写进每个单元格的 data-label，
 * 让移动端 CSS 可以把表格渲染成卡片。
 */
function labelTables() {
  document.querySelectorAll<HTMLTableElement>("table.data-table").forEach((table) => {
    const headers = Array.from(table.tHead?.rows[0]?.cells ?? []).map((cell) =>
      (cell.textContent ?? "").trim(),
    );
    if (!headers.length) return;
    table.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((row) => {
      Array.from(row.cells).forEach((cell, index) => {
        if (cell.colSpan > 1) return;
        cell.dataset.label = headers[index] ?? "";
      });
    });
  });
}

export function useTableLabels() {
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(labelTables);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
}
