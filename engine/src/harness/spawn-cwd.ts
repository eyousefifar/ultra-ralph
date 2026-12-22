import fs from "node:fs";
import path from "node:path";

function realDirectory(p: string): string {
  let real: string;
  try {
    real = fs.realpathSync(p);
  } catch {
    throw new Error(`cwd: path is missing or inaccessible: ${p}`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new Error(`cwd: path is missing or inaccessible: ${p}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`cwd: path is not a directory: ${p}`);
  }
  return real;
}

/** Host spawn right: cwd must realpath-equal or nest inside workspaceRoot. */
export function assertAllowedCwd(workspaceRoot: string, cwd: string): void {
  const workspaceReal = realDirectory(workspaceRoot);
  const cwdReal = realDirectory(cwd);
  if (cwdReal !== workspaceReal && !cwdReal.startsWith(workspaceReal + path.sep)) {
    throw new Error(`cwd is outside the workspace: ${cwd}`);
  }
}
