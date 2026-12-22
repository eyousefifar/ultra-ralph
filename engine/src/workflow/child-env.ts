const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "WINDIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
] as const;

/**
 * Build a host child environment for package tools, setup steps, and command
 * checks. The package only receives basic OS variables and environment values
 * it explicitly declared in `capabilities.secrets` (secrets that are actual
 * environment variables at runtime). Model harness CLIs keep their own env.
 */
export function hostChildEnv(
  base: NodeJS.ProcessEnv,
  declaredSecrets: readonly string[] = [],
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of SAFE_ENV_KEYS) {
    const value = base[key];
    if (value !== undefined) out[key] = value;
  }
  for (const key of declaredSecrets) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) continue;
    const value = base[key];
    if (value !== undefined) out[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}
