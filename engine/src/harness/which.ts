import fs from "node:fs";

/** First executable `bin` on PATH. No shell. */
export function which(bin: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(":")) {
    if (dir === "") continue;
    const full = `${dir}/${bin}`;
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {
      /* next directory */
    }
  }
  return null;
}
