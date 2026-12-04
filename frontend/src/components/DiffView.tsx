interface DiffViewProps {
  text: string;
  maxHeight?: number;
}

export function DiffView({ text, maxHeight }: DiffViewProps) {
  const lines = (text || "").split("\n");
  return (
    <div className="diff-block" style={maxHeight ? { maxHeight } : undefined}>
      {lines.map((line, index) => {
        let className = "diff-line";
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) {
          className += " meta";
        } else if (line.startsWith("@@")) {
          className += " hunk";
        } else if (line.startsWith("+")) {
          className += " add";
        } else if (line.startsWith("-")) {
          className += " del";
        }
        return (
          <div key={index} className={className}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}
