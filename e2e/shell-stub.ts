import fs from "node:fs";
import path from "node:path";
import {
  normalizePrefs,
  plainDirectory,
  rememberSelected,
  validateV1,
  validateV2,
  withSingleGraphOpen,
  type Json,
  type ShellFlags,
} from "./prefs";

export { flagsFromEnv } from "./prefs";
export type { ShellFlags } from "./prefs";

export interface ShellCall {
  command: string;
  args?: Record<string, unknown>;
}

const STATE_FILE = "ultra-state.json";
const WINDOW_BACKGROUNDS = new Set(["#f3f4f7", "#0b1120"]);

export class ShellStub {
  readonly calls: ShellCall[] = [];
  readonly flags: ShellFlags;
  readonly userData: string;
  dark = false;
  windowBackground = "#f3f4f7";
  pickDirectory: string | null = null;
  pickFile: string | null = null;
  savePath: string | null = null;
  private lastAccepted: Json | null = null;
  private current: Json | null = null;
  private loaded = false;

  constructor(options: { userData: string; flags: ShellFlags; dark?: boolean }) {
    this.userData = options.userData;
    this.flags = options.flags;
    this.dark = options.dark ?? false;
  }

  private stateFile(): string {
    return path.join(this.userData, STATE_FILE);
  }

  private readStateFile(): unknown | null {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile(), "utf8"));
    } catch {
      return null;
    }
  }

  private loadWorkingState(): Json | null {
    const parsed = this.readStateFile();
    if (parsed === null) return null;
    if (validateV2(parsed) === null) return parsed as Json;
    if (validateV1(parsed)) return withSingleGraphOpen(parsed);
    return null;
  }

  private saveAtomic(state: Json): void {
    const next = normalizePrefs(state);
    fs.mkdirSync(this.userData, { recursive: true });
    const file = this.stateFile();
    const tmp = `${file}.tmp`;
    const data = JSON.stringify(next, null, 2);
    const fd = fs.openSync(tmp, "w");
    try {
      fs.writeFileSync(fd, data, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmp, file);
    } catch (error) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  /** Flush the last accepted snapshot synchronously. */
  flush(): boolean {
    if (this.lastAccepted === null) return true;
    try {
      this.saveAtomic(this.lastAccepted);
      return true;
    } catch {
      return false;
    }
  }

  async invoke(command: string, args?: Record<string, unknown>): Promise<unknown> {
    this.calls.push(args === undefined ? { command } : { command, args });
    switch (command) {
      case "shell_flags":
        return this.flags;
      case "appearance_sync":
        return this.dark;
      case "prefs_load": {
        const state = this.loadWorkingState();
        this.loaded = true;
        if (state !== null) {
          this.current = state;
          this.lastAccepted = state;
        }
        return state;
      }
      case "prefs_save": {
        const value = args?.value;
        const error = validateV2(value);
        if (error !== null) throw new Error(`state save rejected: ${error}`);
        const snapshot = value as Json;
        this.current = snapshot;
        this.lastAccepted = snapshot;
        try {
          this.saveAtomic(snapshot);
        } catch (cause) {
          throw new Error(`state save failed: ${String(cause).slice(0, 200)}`);
        }
        return undefined;
      }
      case "prefs_flush":
        return this.flush();
      case "set_window_background": {
        const hex = typeof args?.hex === "string" ? args.hex.toLowerCase() : "";
        if (WINDOW_BACKGROUNDS.has(hex)) this.windowBackground = hex;
        return undefined;
      }
      case "pick_directory": {
        const picked = this.pickDirectory;
        if (picked !== null && plainDirectory(picked) && this.loaded) {
          const base = this.current ?? this.loadWorkingState() ?? { version: 2, recentProjects: [] };
          try {
            const next = rememberSelected(base, picked);
            this.saveAtomic(next);
            this.current = next;
            this.lastAccepted = next;
          } catch {
            /* best effort like main's recent-project update */
          }
        }
        return picked;
      }
      case "pick_file":
        return this.pickFile;
      case "pick_save_path":
        return this.savePath ?? (typeof args?.defaultPath === "string" ? args.defaultPath : null);
      case "open_recent_project": {
        const dir = typeof args?.dir === "string" ? args.dir : "";
        if (dir.trim() === "") return null;
        const current = this.current ?? this.loadWorkingState();
        if (current === null) return null;
        const normalized = normalizePrefs(current);
        const listed = Array.isArray(normalized.recentProjects) && normalized.recentProjects.includes(dir);
        if (!listed || !plainDirectory(dir)) return null;
        const next = rememberSelected(normalized, dir);
        try {
          this.saveAtomic(next);
        } catch {
          return null;
        }
        this.current = next;
        this.lastAccepted = next;
        return dir;
      }
      case "updater_download":
      case "updater_install":
      case "updater_check":
        return null;
      default:
        return null;
    }
  }
}

export function createShellStub(options: { userData: string; flags: ShellFlags; dark?: boolean }): ShellStub {
  return new ShellStub(options);
}
