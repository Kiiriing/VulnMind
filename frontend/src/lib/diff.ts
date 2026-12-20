export type DiffLineKind = "context" | "add" | "del" | "hunk" | "meta";

export interface DiffRow {
  kind: DiffLineKind;
  oldNo: string;
  newNo: string;
  sign: string;
  code: string;
  raw: string;
}

export interface ParsedDiffFile {
  oldPath: string | null;
  newPath: string | null;
  paths: string[];
  renameFrom: string | null;
  renameTo: string | null;
  binary: boolean;
  hasHunks: boolean;
  incomplete: boolean;
  rows: DiffRow[];
  text: string;
}

export interface ParsedDiffResult {
  files: ParsedDiffFile[];
  preamble: DiffRow[];
  rows: DiffRow[];
  incomplete: boolean;
}

interface FileBuilder {
  startedByGit: boolean;
  oldPath: string | null;
  newPath: string | null;
  paths: string[];
  renameFrom: string | null;
  renameTo: string | null;
  binary: boolean;
  hasHunks: boolean;
  incomplete: boolean;
  rows: DiffRow[];
  rawLines: string[];
}

function unquotePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

export function normalizeDiffPath(value: string): string {
  let next = unquotePath(value).replace(/\\/g, "/").trim();
  while (next.startsWith("./")) next = next.slice(2);
  return next;
}

function stripPrefix(value: string, prefix: "a/" | "b/"): string {
  const normalized = normalizeDiffPath(value);
  return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
}

function addPath(file: FileBuilder, value: string | null) {
  if (!value) return;
  if (!file.paths.includes(value)) file.paths.push(value);
}

export function isBinaryMarkerLine(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed === "GIT binary patch" || /^Binary files .+ and .+ differ$/.test(trimmed)
  );
}

function metaRow(raw: string): DiffRow {
  return { kind: "meta", oldNo: "", newNo: "", sign: "", code: raw, raw };
}

function looseRow(raw: string): DiffRow {
  if (raw === "") return { kind: "context", oldNo: "", newNo: "", sign: " ", code: "", raw };
  if (raw.startsWith("+")) {
    return { kind: "add", oldNo: "", newNo: "", sign: "+", code: raw.slice(1), raw };
  }
  if (raw.startsWith("-")) {
    return { kind: "del", oldNo: "", newNo: "", sign: "−", code: raw.slice(1), raw };
  }
  if (raw.startsWith(" ")) {
    return { kind: "context", oldNo: "", newNo: "", sign: " ", code: raw.slice(1), raw };
  }
  return { kind: "context", oldNo: "", newNo: "", sign: " ", code: raw, raw };
}

function parseGitHeader(line: string): { oldPath: string | null; newPath: string | null } {
  const rest = line.slice("diff --git ".length).trim();
  const quoted = /^"(.*)" "(.*)"$/.exec(rest);
  if (quoted) {
    return {
      oldPath: stripPrefix(quoted[1], "a/"),
      newPath: stripPrefix(quoted[2], "b/"),
    };
  }
  const match = /^a\/(.+) b\/(.+)$/.exec(rest);
  if (match) {
    return {
      oldPath: normalizeDiffPath(match[1]),
      newPath: normalizeDiffPath(match[2]),
    };
  }
  const splitAt = rest.indexOf(" b/");
  if (splitAt > 0) {
    return {
      oldPath: stripPrefix(rest.slice(0, splitAt), "a/"),
      newPath: stripPrefix(rest.slice(splitAt + 1), "b/"),
    };
  }
  return { oldPath: null, newPath: null };
}

function parseHeaderPath(line: string, kind: "old" | "new"): string | null {
  const value = line.slice(4).trim();
  if (!value) return null;
  const unquoted = unquotePath(value);
  if (unquoted === "/dev/null") return null;
  if (kind === "old") return stripPrefix(unquoted, "a/");
  return stripPrefix(unquoted, "b/");
}

export function parseUnifiedDiffText(diffText: string): ParsedDiffResult {
  const source = diffText ?? "";
  if (!source.trim()) {
    return { files: [], preamble: [], rows: [], incomplete: false };
  }
  const lines = source.split("\n");
  const files: FileBuilder[] = [];
  const preamble: DiffRow[] = [];
  let current: FileBuilder | null = null;
  let inHunk = false;
  let inBinaryBlob = false;
  let oldRemaining = 0;
  let newRemaining = 0;
  let oldLine = 0;
  let newLine = 0;
  let incomplete = false;

  const startFile = (startedByGit: boolean): FileBuilder => {
    const file: FileBuilder = {
      startedByGit,
      oldPath: null,
      newPath: null,
      paths: [],
      renameFrom: null,
      renameTo: null,
      binary: false,
      hasHunks: false,
      incomplete: false,
      rows: [],
      rawLines: [],
    };
    files.push(file);
    return file;
  };

  const markIncomplete = () => {
    incomplete = true;
    if (current) current.incomplete = true;
  };

  const pushRow = (row: DiffRow, raw: string, file: FileBuilder | null = current) => {
    if (file) {
      file.rows.push(row);
      file.rawLines.push(raw);
    } else {
      preamble.push(row);
    }
  };

  let index = 0;
  while (index < lines.length) {
    const raw = lines[index];

    if (inHunk) {
      if (!current) current = startFile(false);
      const hunkFile = current;
      if (raw.startsWith("\\")) {
        pushRow(metaRow(raw), raw);
        index += 1;
        continue;
      }
      const first = raw.charAt(0);
      if (raw === "") {
        if (oldRemaining > 0 && newRemaining > 0) {
          hunkFile.rows.push({
            kind: "context",
            oldNo: String(oldLine),
            newNo: String(newLine),
            sign: " ",
            code: "",
            raw,
          });
          hunkFile.rawLines.push(raw);
          oldLine += 1;
          newLine += 1;
          oldRemaining -= 1;
          newRemaining -= 1;
          if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false;
          index += 1;
          continue;
        }
        markIncomplete();
        inHunk = false;
        // 交由外层按普通行继续处理
      } else if (first === "-" && oldRemaining > 0) {
        hunkFile.rows.push({
          kind: "del",
          oldNo: String(oldLine),
          newNo: "",
          sign: "−",
          code: raw.slice(1),
          raw,
        });
        hunkFile.rawLines.push(raw);
        oldLine += 1;
        oldRemaining -= 1;
        if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false;
        index += 1;
        continue;
      } else if (first === "+" && newRemaining > 0) {
        hunkFile.rows.push({
          kind: "add",
          oldNo: "",
          newNo: String(newLine),
          sign: "+",
          code: raw.slice(1),
          raw,
        });
        hunkFile.rawLines.push(raw);
        newLine += 1;
        newRemaining -= 1;
        if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false;
        index += 1;
        continue;
      } else if (first === " " && oldRemaining > 0 && newRemaining > 0) {
        hunkFile.rows.push({
          kind: "context",
          oldNo: String(oldLine),
          newNo: String(newLine),
          sign: " ",
          code: raw.slice(1),
          raw,
        });
        hunkFile.rawLines.push(raw);
        oldLine += 1;
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false;
        index += 1;
        continue;
      } else {
        if (oldRemaining > 0 || newRemaining > 0) markIncomplete();
        inHunk = false;
        // 交由外层按文件头或元信息继续处理
      }
    }

    if (raw.startsWith("diff --git ")) {
      inBinaryBlob = false;
      current = startFile(true);
      const header = parseGitHeader(raw);
      current.oldPath = header.oldPath;
      current.newPath = header.newPath;
      addPath(current, header.oldPath);
      addPath(current, header.newPath);
      pushRow(metaRow(raw), raw);
      index += 1;
      continue;
    }

    const nextLine = lines[index + 1];
    const isHeaderPair =
      raw.startsWith("--- ") && typeof nextLine === "string" && nextLine.startsWith("+++ ");
    if (isHeaderPair) {
      inBinaryBlob = false;
      if (!current || !current.startedByGit) {
        current = startFile(false);
      }
      const oldPath = parseHeaderPath(raw, "old");
      const newPath = parseHeaderPath(nextLine, "new");
      if (oldPath) {
        current.oldPath = oldPath;
        addPath(current, oldPath);
      }
      if (newPath) {
        current.newPath = newPath;
        addPath(current, newPath);
      }
      pushRow(metaRow(raw), raw);
      pushRow(metaRow(nextLine), nextLine);
      index += 2;
      continue;
    }

    if (raw.startsWith("@@")) {
      if (!current) current = startFile(false);
      inBinaryBlob = false;
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (match) {
        oldLine = Number(match[1]);
        oldRemaining = match[2] === undefined ? 1 : Number(match[2]);
        newLine = Number(match[3]);
        newRemaining = match[4] === undefined ? 1 : Number(match[4]);
        inHunk = oldRemaining > 0 || newRemaining > 0;
      } else {
        oldRemaining = 0;
        newRemaining = 0;
        inHunk = false;
        markIncomplete();
      }
      current.hasHunks = true;
      pushRow(metaRow(raw), raw);
      current.rows[current.rows.length - 1] = {
        kind: "hunk",
        oldNo: "",
        newNo: "",
        sign: "",
        code: raw,
        raw,
      };
      index += 1;
      continue;
    }

    if (inBinaryBlob && current?.binary) {
      pushRow(metaRow(raw), raw);
      index += 1;
      continue;
    }

    if (isBinaryMarkerLine(raw)) {
      if (current) {
        current.binary = true;
        pushRow(metaRow(raw), raw);
        if (raw.trim() === "GIT binary patch") inBinaryBlob = true;
      } else {
        preamble.push(metaRow(raw));
      }
      index += 1;
      continue;
    }

    const renameFrom = /^rename from (.+)$/.exec(raw);
    const renameTo = /^rename to (.+)$/.exec(raw);
    if (renameFrom || renameTo) {
      if (!current) current = startFile(false);
      if (renameFrom) {
        current.renameFrom = normalizeDiffPath(renameFrom[1]);
        addPath(current, current.renameFrom);
      }
      if (renameTo) {
        current.renameTo = normalizeDiffPath(renameTo[1]);
        addPath(current, current.renameTo);
      }
      pushRow(metaRow(raw), raw);
      index += 1;
      continue;
    }

    if (
      /^(index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |copy from |copy to )/.test(
        raw,
      )
    ) {
      pushRow(metaRow(raw), raw);
      index += 1;
      continue;
    }

    if (raw.startsWith("--- ") || raw.startsWith("+++ ") || raw.startsWith("\\")) {
      pushRow(metaRow(raw), raw);
      index += 1;
      continue;
    }

    pushRow(looseRow(raw), raw);
    index += 1;
  }

  if (inHunk && (oldRemaining > 0 || newRemaining > 0)) {
    markIncomplete();
  }

  const parsedFiles: ParsedDiffFile[] = files.map((file) => ({
    oldPath: file.oldPath,
    newPath: file.newPath,
    paths: file.paths,
    renameFrom: file.renameFrom,
    renameTo: file.renameTo,
    binary: file.binary,
    hasHunks: file.hasHunks,
    incomplete: file.incomplete,
    rows: file.rows,
    text: file.rawLines.join("\n"),
  }));

  const rows: DiffRow[] = [...preamble];
  for (const file of parsedFiles) rows.push(...file.rows);

  return { files: parsedFiles, preamble, rows, incomplete };
}

export function extractFileDiffSegment(
  diffText: string,
  path: string,
): { text: string; binary: boolean } | null {
  const text = diffText ?? "";
  if (!text.trim()) return null;
  const parsed = parseUnifiedDiffText(text);
  const files = parsed.files.filter((file) => file.rows.length > 0 || file.text.trim());
  if (!files.length) return null;
  const target = normalizeDiffPath(path);

  let chosen: ParsedDiffFile | null = null;
  if (target) {
    const matches = files.filter((file) => file.paths.includes(target));
    if (matches.length === 1) chosen = matches[0];
    else if (matches.length > 1) return null;
  }
  if (!chosen) {
    if (files.length === 1 && !files[0].paths.length) {
      chosen = files[0];
    } else if (!target && files.length === 1) {
      chosen = files[0];
    } else {
      return null;
    }
  }
  return { text: chosen.text, binary: chosen.binary };
}
