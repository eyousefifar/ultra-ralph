/** First `## Reads` heading, then `- <token>` lines until the next `## ` heading. */
export function readPaths(markdown: string): string[] {
  const start = markdown.search(/^## Reads\s*$/m);
  if (start < 0) return [];
  const paths: string[] = [];
  for (const line of markdown.slice(start).split("\n").slice(1)) {
    if (/^## /.test(line)) break;
    const found = line.match(/^-\s+(\S+)/);
    if (found?.[1]) paths.push(found[1]);
  }
  return paths;
}

/** Prose is everything before the first Reads block, without trailing whitespace. */
export function proseOf(markdown: string): string {
  const start = markdown.search(/^## Reads\s*$/m);
  const prose = start < 0 ? markdown : markdown.slice(0, start);
  return prose.replace(/\s*$/, "");
}

/** Stored agent document: prose, plus a Reads block when there are paths. */
export function agentDocument(prose: string, reads: string[]): string {
  const body = prose.replace(/\s*$/, "");
  if (reads.length === 0) return `${body}\n`;
  return `${body}\n\n## Reads\n${reads.map((item) => `- ${item}`).join("\n")}\n`;
}

/**
 * Compile window and run prompt. The Reads block is not copied again.
 * `prose.trim()`, then each file as `---\n<path>\n\n<body.trim()>`, joined by a blank line.
 */
export function finalForm(prose: string, files: { path: string; text: string }[]): string {
  const parts = [prose.trim()];
  for (const file of files) parts.push(`---\n${file.path}\n\n${file.text.trim()}`);
  return parts.join("\n\n");
}

/** A name without `/` becomes `skills/<name>.md`. A name with `/` gains `.md` if missing. */
export function filePathFromName(raw: string): string {
  const name = raw.trim();
  if (
    !name ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    return "";
  }
  if (name.includes("/")) return name.toLowerCase().endsWith(".md") ? name : `${name}.md`;
  const base = name.replace(/\.md$/i, "");
  if (!base) return "";
  return `skills/${base}.md`;
}

export function stubForPath(filePath: string): string {
  const base = filePath.split("/").pop()?.replace(/\.md$/i, "") || "file";
  return `# ${base}\n\nFile added in Studio.\n`;
}

export const MISSING_FILE = "(this file is not in the project)";
