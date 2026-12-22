import type { GraphApi, PackageApi, PreloadApi, ProjectApi } from "@shared/preload-api";
import type { PackageCompileIssue } from "@shared/preload-api";
import { extractRecentProjects } from "./context";
import { errorText } from "./errors";
import type { BridgeRuntime } from "./runtime";
import { invokeSafe } from "./tauri";

const NO_PROJECT = "no project is open";
const NO_GRAPH = "no graph file is open";

function refusal(error: unknown): string {
  return errorText(error, "request failed").slice(0, 400);
}

function refusedMessage(value: unknown): string | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.refused === "string" && record.refused !== "") return record.refused;
  if (record.ok === false && typeof record.reason === "string" && record.reason !== "") return record.reason;
  return null;
}

export function buildProjectGraphApi(runtime: BridgeRuntime): Pick<PreloadApi, "project" | "graph" | "package"> {
  const { client, context } = runtime;

  const rememberProject = async (projectRoot: string): Promise<void> => {
    if (!client.hasRole("run")) return;
    await client.rpc("run", "project.use", { projectRoot }).catch(() => {});
  };

  const project: ProjectApi = {
    async select() {
      try {
        const picked = await invokeSafe<unknown>("pick_directory", {
          title: "Select project",
        });
        if (typeof picked !== "string" || picked.trim() === "") return null;
        context.select(picked);
        await rememberProject(picked);
        return picked;
      } catch {
        return null;
      }
    },
    async recent() {
      try {
        const prefs = await invokeSafe<unknown>("prefs_load");
        context.cachePrefs(prefs);
        return extractRecentProjects(prefs);
      } catch {
        return context.recent();
      }
    },
    async openRecent(dir) {
      if (typeof dir !== "string" || dir.trim() === "") return null;
      try {
        const result = await invokeSafe<unknown>("open_recent_project", {
          dir,
        });
        if (typeof result !== "string" || result.trim() === "") return null;
        context.select(result);
        await rememberProject(result);
        return result;
      } catch {
        return null;
      }
    },
    async list() {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return { refused: NO_PROJECT };
      try {
        return await client.rpc<{ paths: string[] } | { refused: string }>("run", "project.list", { projectRoot });
      } catch (error) {
        return { refused: refusal(error) };
      }
    },
    async read(req) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return { path: req.path, reason: NO_PROJECT };
      try {
        return await client.rpc<{ path: string; text: string } | { path: string; reason: string }>(
          "run",
          "project.read",
          { projectRoot, path: req.path },
        );
      } catch (error) {
        return { path: req.path, reason: refusal(error) };
      }
    },
    async write(req) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return { path: req.path, reason: NO_PROJECT };
      try {
        return await client.rpc<{ ok: true; path: string } | { path: string; reason: string }>("run", "project.write", {
          projectRoot,
          path: req.path,
          text: req.text,
          ...(req.createOnly !== undefined ? { createOnly: req.createOnly } : {}),
        });
      } catch (error) {
        return { path: req.path, reason: refusal(error) };
      }
    },
    async delete(req) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return { path: req.path, reason: NO_PROJECT };
      try {
        return await client.rpc<{ ok: true; path: string } | { path: string; reason: string }>(
          "run",
          "project.delete",
          { projectRoot, path: req.path },
        );
      } catch (error) {
        return { path: req.path, reason: refusal(error) };
      }
    },
  };

  const graph: GraphApi = {
    async list() {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return [];
      try {
        const result = await client.rpc<unknown>("run", "graph.list", {
          projectRoot,
        });
        if (Array.isArray(result)) return result.filter((name): name is string => typeof name === "string");
        if (result !== null && typeof result === "object") {
          const paths = (result as { paths?: unknown }).paths;
          if (Array.isArray(paths)) return paths.filter((name): name is string => typeof name === "string");
        }
        return [];
      } catch {
        return [];
      }
    },
    async open(name) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return null;
      try {
        const result = await client.rpc<unknown>("run", "graph.open", {
          projectRoot,
          name,
        });
        if (typeof result === "string" && result.trim() !== "") {
          context.setOpenGraph(result);
          return result;
        }
        return null;
      } catch {
        return null;
      }
    },
    async read(name) {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return { refused: NO_PROJECT };
      try {
        return await client.rpc<unknown>("run", "graph.read", {
          projectRoot,
          name,
        });
      } catch (error) {
        return { refused: refusal(error) };
      }
    },
    async ensure() {
      const projectRoot = context.projectRoot;
      if (projectRoot === null) return { refused: NO_PROJECT };
      try {
        const params: Record<string, unknown> = { projectRoot };
        if (context.openGraph !== null) params.openGraph = context.openGraph;
        const result = await client.rpc<unknown>("run", "graph.ensure", params);
        if (result !== null && typeof result === "object") {
          const name = (result as { name?: unknown }).name;
          if (typeof name === "string" && name.trim() !== "") context.setOpenGraph(name);
        }
        return result;
      } catch (error) {
        return { refused: refusal(error) };
      }
    },
    write(graphPayload) {
      const projectRoot = context.projectRoot;
      const graphFile = context.openGraph;
      if (projectRoot === null || graphFile === null) {
        runtime.graphRefused.emit(NO_GRAPH);
        return;
      }
      runtime.enqueueGraphWrite(async () => {
        try {
          const result = await client.rpc<unknown>("run", "graph.write", {
            projectRoot,
            graphFile,
            graph: graphPayload,
          });
          const message = refusedMessage(result);
          if (message !== null) runtime.graphRefused.emit(message);
        } catch (error) {
          runtime.graphRefused.emit(refusal(error));
        }
      });
    },
    onRefused(listener) {
      return runtime.graphRefused.subscribe(listener);
    },
  };

  const packageApi: PackageApi = {
    async open() {
      try {
        const picked = await invokeSafe<unknown>("pick_directory", {
          title: "Open workflow package",
          remember: false,
        });
        if (typeof picked !== "string" || picked.trim() === "") return { cancelled: true };
        return await client.rpc<{ root: string } | { cancelled: true } | { refused: string }>("run", "package.open", {
          root: picked,
        });
      } catch (error) {
        return { refused: refusal(error) };
      }
    },
    async root() {
      try {
        return await client.rpc<{ root: string | null }>("run", "package.root", {});
      } catch {
        return { root: null };
      }
    },
    async close() {
      try {
        return await client.rpc<{ ok: true }>("run", "package.close", {});
      } catch {
        return { ok: true };
      }
    },
    async list() {
      try {
        return await client.rpc<{ root: string; paths: string[] } | { refused: string }>("run", "package.list", {});
      } catch (error) {
        return { refused: refusal(error) };
      }
    },
    async read(req) {
      try {
        return await client.rpc<{ path: string; text: string } | { path: string; reason: string }>(
          "run",
          "package.read",
          { path: req.path },
        );
      } catch (error) {
        return { path: req.path, reason: refusal(error) };
      }
    },
    async write(req) {
      try {
        return await client.rpc<{ ok: true; path: string } | { path: string; reason: string }>("run", "package.write", {
          path: req.path,
          text: req.text,
          ...(req.createOnly !== undefined ? { createOnly: req.createOnly } : {}),
        });
      } catch (error) {
        return { path: req.path, reason: refusal(error) };
      }
    },
    async compile() {
      try {
        return await client.rpc<{ ok: true; lock: unknown } | { ok: false; issues: PackageCompileIssue[] }>(
          "run",
          "package.compile",
          {},
        );
      } catch (error) {
        return {
          ok: false,
          issues: [{ file: "(package)", field: "(root)", message: refusal(error) }],
        };
      }
    },
  };

  return { project, graph, package: packageApi };
}
