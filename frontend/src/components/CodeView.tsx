import { useEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { useTheme } from "../lib/theme";

const lightTheme = EditorView.theme(
  {
    "&": { backgroundColor: "transparent", color: "var(--text)" },
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: "var(--muted-2)",
      borderRight: "1px solid var(--border-soft)",
    },
    ".cm-activeLine": { backgroundColor: "rgba(15, 23, 42, 0.035)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(6, 182, 212, 0.22)",
    },
    ".cm-cursor": { borderLeftColor: "var(--text)" },
  },
  { dark: false },
);

interface CodeViewProps {
  value: string;
  height?: number | string;
  highlightLine?: number | null;
  onMount?: (view: EditorView) => void;
}

export function CodeView({ value, height = 420, highlightLine, onMount }: CodeViewProps) {
  const container = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const { theme } = useTheme();

  useEffect(() => {
    if (!container.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        theme === "dark" ? oneDark : lightTheme,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        keymap.of([]),
      ],
    });
    const instance = new EditorView({ state, parent: container.current });
    view.current = instance;
    onMount?.(instance);

    if (highlightLine && highlightLine > 0) {
      const line = instance.state.doc.line(Math.min(highlightLine, instance.state.doc.lines));
      instance.dispatch({
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
    }

    return () => {
      instance.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, highlightLine, theme]);

  return (
    <div className="code-view" style={{ height }}>
      <div ref={container} style={{ height: "100%" }} />
    </div>
  );
}
