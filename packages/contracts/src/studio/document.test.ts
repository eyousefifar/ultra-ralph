import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { agentDocument, filePathFromName, finalForm, proseOf, readPaths } from "./document";

const gist = fs.readFileSync(path.resolve(__dirname, "../../../../design/ui/library/docs/the-gist-of-mobx.md"), "utf8");

const prose = "# Content summarizer\n\nOn failure, retry the render.\n";

describe("readPaths", () => {
  it("reads the first Reads block and stops at the next heading", () => {
    const markdown = agentDocument(prose, ["docs/the-gist-of-mobx.md", "skills/pdf.md"]) + "\n## Later\n- ignored.md\n";
    expect(readPaths(markdown)).toEqual(["docs/the-gist-of-mobx.md", "skills/pdf.md"]);
    expect(readPaths(`${markdown}\n## Reads\n- second.md\n`)).toEqual(["docs/the-gist-of-mobx.md", "skills/pdf.md"]);
    expect(readPaths(prose)).toEqual([]);
  });
});

describe("agentDocument", () => {
  it("stores prose plus a newline when there are no reads", () => {
    expect(agentDocument("  hello  \n", [])).toBe("  hello\n");
    expect(proseOf(agentDocument(prose, []))).toBe(prose.replace(/\s*$/, ""));
  });

  it("appends a Reads block of path lines", () => {
    const doc = agentDocument(prose, ["docs/the-gist-of-mobx.md"]);
    expect(doc).toBe(`${prose.replace(/\s*$/, "")}\n\n## Reads\n- docs/the-gist-of-mobx.md\n`);
    expect(readPaths(doc)).toEqual(["docs/the-gist-of-mobx.md"]);
  });
});

describe("finalForm", () => {
  it("joins trimmed prose and each gist body, and does not copy the Reads block", () => {
    const form = finalForm(proseOf(agentDocument(prose, ["docs/the-gist-of-mobx.md"])), [
      { path: "docs/the-gist-of-mobx.md", text: gist },
    ]);
    expect(form.startsWith(prose.trim())).toBe(true);
    expect(form).toContain(`---\ndocs/the-gist-of-mobx.md\n\n${gist.trim()}`);
    expect(form).not.toContain("## Reads");
    expect(form).toContain("makeObservable");
  });
});

describe("filePathFromName", () => {
  it("maps a bare name under skills and keeps a slashed path", () => {
    expect(filePathFromName("voice")).toBe("skills/voice.md");
    expect(filePathFromName("voice.md")).toBe("skills/voice.md");
    expect(filePathFromName("docs/voice")).toBe("docs/voice.md");
    expect(filePathFromName("docs/voice.md")).toBe("docs/voice.md");
    expect(filePathFromName("../secret.md")).toBe("");
    expect(filePathFromName("")).toBe("");
  });
});
