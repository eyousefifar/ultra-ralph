import { makeAutoObservable } from "mobx";
import { hashPromptText, type PromptVersionT } from "@shared/contracts/prompt";

export const MAX_PROMPT_CHARS = 100_000;

export function makeVersion(
  version: number,
  label: PromptVersionT["label"],
  text: string,
  createdAt = Date.now(),
): PromptVersionT {
  const body = text === "" ? "\n" : text;
  return { version, label, hash: hashPromptText(body), text: body, createdAt };
}

/** One agent's version list. Drafts are editable. Publish freezes the selected row. */
export class PromptStore {
  versions: PromptVersionT[] = [];
  selectedVersion = 0;
  lastError = "";

  constructor(versions: PromptVersionT[] = []) {
    this.versions = versions;
    this.selectedVersion = versions.at(-1)?.version ?? 0;
    makeAutoObservable(this);
  }

  get selected(): PromptVersionT | undefined {
    return this.versions.find((row) => row.version === this.selectedVersion);
  }

  get selectedText(): string {
    return this.selected?.text ?? "";
  }

  get selectedLabel(): PromptVersionT["label"] | undefined {
    return this.selected?.label;
  }

  frozenByVersion(version: number): PromptVersionT | undefined {
    const row = this.versions.find((item) => item.version === version);
    if (!row || row.label !== "frozen") return undefined;
    return row;
  }

  select(version: number): void {
    if (!this.versions.some((row) => row.version === version)) {
      this.lastError = `unknown prompt version v${version}`;
      return;
    }
    this.selectedVersion = version;
    this.lastError = "";
  }

  setText(text: string): void {
    const row = this.selected;
    if (!row || row.label !== "draft") {
      this.lastError = "only a draft can be edited";
      return;
    }
    if (text.length > MAX_PROMPT_CHARS) {
      this.lastError = "document exceeds 100000 characters";
      return;
    }
    const body = text === "" ? "\n" : text;
    if (row.text === body) return;
    row.text = body;
    row.hash = hashPromptText(body);
    this.lastError = "";
  }

  /** Freeze the selected draft in place and append the next draft with the same text. */
  publish(): { version: number; hash: string } | null {
    const row = this.selected;
    if (!row || row.label !== "draft") return null;
    row.label = "frozen";
    row.hash = hashPromptText(row.text);
    const next = Math.max(...this.versions.map((item) => item.version)) + 1;
    this.versions.push(makeVersion(next, "draft", row.text));
    this.selectedVersion = next;
    this.lastError = "";
    return { version: row.version, hash: row.hash };
  }

  /** Copy a frozen or archived row into a new draft. A draft is left alone. */
  restore(): number | null {
    const row = this.selected;
    if (!row || row.label === "draft") return null;
    const next = Math.max(...this.versions.map((item) => item.version)) + 1;
    this.versions.push(makeVersion(next, "draft", row.text));
    this.selectedVersion = next;
    this.lastError = "";
    return next;
  }

  load(versions: PromptVersionT[], selected: number): void {
    this.versions = versions.map((row) => ({ ...row }));
    const match = this.versions.find((row) => row.version === selected);
    this.selectedVersion = match?.version ?? this.versions.at(-1)?.version ?? 0;
    this.lastError = "";
  }

  resetForTest(): void {
    this.versions = [];
    this.selectedVersion = 0;
    this.lastError = "";
  }
}

export const promptStore = new PromptStore();
