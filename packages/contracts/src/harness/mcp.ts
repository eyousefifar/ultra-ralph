/** One MCP server descriptor handed to a harness for a single turn.
 *  The runtime keeps this per-run and scoped; it is never a global registration. */
export interface McpServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}
