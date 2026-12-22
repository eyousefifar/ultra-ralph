import {
  ChatWriteRpc,
  GraphEnsureRpc,
  GraphListRpc,
  GraphOpenRpc,
  GraphReadRpc,
  GraphWriteRpc,
  LibraryImportRpc,
  PackageClosedRpc,
  PackageOpenRpc,
  PackageReadRpc,
  PackageWriteRpc,
  ProjectListRpc,
  ProjectReadRpc,
  ProjectScopedRpc,
  ProjectUseRpc,
  ProjectWriteRpc,
  StudioWriteRpc,
} from "@shared/contracts/engine";
import { compilePackage } from "@shared/workflow/compiler";
import { expectValue } from "../protocol/errors";
import type { EngineModule } from "../protocol/types";
import { emptyChatFile, readChatFile, writeChatFile } from "./chat";
import { emptyGraphForFolder, graphFileExists, listTopLevelGraphs, readGraphFile, writeGraphFile } from "./graph";
import { importLibraryFromDir } from "./library";
import { isWorkflowPackageDir, listPackageFiles, readPackageText, writePackageText } from "./package";
import { canonicalDirectory } from "./paths";
import { deleteProjectMarkdown, listProjectMarkdown, readProjectMarkdown, writeProjectMarkdown } from "./project";
import { readStudioFile, writeStudioFile } from "./studio";

const EMPTY_PACKAGE = {} as const;

function expectEmptyPackageParams(params: unknown, what: string): void {
  if (params === undefined || params === null) return;
  expectValue<typeof EMPTY_PACKAGE>(PackageClosedRpc, params, what);
}

/** FS, graph, Studio/Chat document, package, and library RPC handlers. */
export function createFsModule(): EngineModule {
  let lastProjectRoot: string | null = null;
  const openGraphByRoot = new Map<string, string>();
  let packageRoot: string | null = null;

  const rememberGraph = (rootReal: string, name: string): void => {
    openGraphByRoot.set(rootReal, name);
  };

  const resolveGraphName = (rootReal: string): string | null => {
    const tracked = openGraphByRoot.get(rootReal);
    if (tracked !== undefined && graphFileExists(rootReal, tracked)) return tracked;
    const names = listTopLevelGraphs(rootReal);
    if (names.length === 1) return names[0]!;
    return null;
  };

  const currentPackage = (): string | null => {
    if (!packageRoot || !isWorkflowPackageDir(packageRoot)) return null;
    return packageRoot;
  };

  return {
    health: () => ({ projectRoot: lastProjectRoot, packageRoot }),
    methods: {
      "project.use": (params) => {
        const { projectRoot } = expectValue<{ projectRoot: string }>(ProjectUseRpc, params, "project.use");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        lastProjectRoot = root;
        return { ok: true };
      },
      "project.list": (params) => {
        const { projectRoot } = expectValue<{ projectRoot: string }>(ProjectListRpc, params, "project.list");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        return listProjectMarkdown(root);
      },
      "project.read": (params) => {
        const { projectRoot, path } = expectValue<{
          projectRoot: string;
          path: string;
        }>(ProjectReadRpc, params, "project.read");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { path, reason: "project is not a directory" };
        return readProjectMarkdown(root, path);
      },
      "project.write": (params) => {
        const { projectRoot, path, text, createOnly } = expectValue<{
          projectRoot: string;
          path: string;
          text: string;
          createOnly?: boolean;
        }>(ProjectWriteRpc, params, "project.write");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { path, reason: "project is not a directory" };
        return writeProjectMarkdown(root, path, text, createOnly === true);
      },
      "project.delete": (params) => {
        const { projectRoot, path } = expectValue<{
          projectRoot: string;
          path: string;
        }>(ProjectReadRpc, params, "project.delete");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { path, reason: "project is not a directory" };
        return deleteProjectMarkdown(root, path);
      },
      "graph.list": (params) => {
        const { projectRoot } = expectValue<{ projectRoot: string }>(GraphListRpc, params, "graph.list");
        const root = canonicalDirectory(projectRoot);
        if (!root) return [];
        return listTopLevelGraphs(root);
      },
      "graph.read": (params) => {
        const { projectRoot, name } = expectValue<{
          projectRoot: string;
          name: string;
        }>(GraphReadRpc, params, "graph.read");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        const result = readGraphFile(root, name);
        if (!("refused" in result)) rememberGraph(root, name);
        return result;
      },
      "graph.open": (params) => {
        const { projectRoot, name } = expectValue<{
          projectRoot: string;
          name: string;
        }>(GraphOpenRpc, params, "graph.open");
        const root = canonicalDirectory(projectRoot);
        if (!root || !graphFileExists(root, name)) return null;
        rememberGraph(root, name);
        return name;
      },
      "graph.ensure": (params) => {
        const { projectRoot, openGraph } = expectValue<{
          projectRoot: string;
          openGraph?: string;
        }>(GraphEnsureRpc, params, "graph.ensure");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        const names = listTopLevelGraphs(root);
        if (names.length === 0) {
          const created = emptyGraphForFolder(root);
          const wrote = writeGraphFile(root, created.name, created.graph);
          if ("refused" in wrote) return { refused: wrote.refused };
          rememberGraph(root, created.name);
          return { name: created.name, graph: created.graph };
        }
        const name = openGraph !== undefined && names.includes(openGraph) ? openGraph : names[0]!;
        const read = readGraphFile(root, name);
        if ("refused" in read) return { refused: read.refused, name };
        rememberGraph(root, name);
        return { name, graph: read };
      },
      "graph.write": (params) => {
        const { projectRoot, graphFile, graph } = expectValue<{
          projectRoot: string;
          graphFile: string;
          graph: unknown;
        }>(GraphWriteRpc, params, "graph.write");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        const result = writeGraphFile(root, graphFile, graph);
        if ("ok" in result) rememberGraph(root, graphFile);
        return result;
      },
      "studio.read": (params) => {
        const { projectRoot } = expectValue<{ projectRoot: string }>(ProjectScopedRpc, params, "studio.read");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        const name = resolveGraphName(root);
        if (!name) return { refused: "no graph file is open" };
        return readStudioFile(root, name);
      },
      "studio.write": (params) => {
        const { projectRoot, file } = expectValue<{
          projectRoot: string;
          file: unknown;
        }>(StudioWriteRpc, params, "studio.write");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        const name = resolveGraphName(root);
        if (!name) return { refused: "no graph file is open" };
        return writeStudioFile(root, name, file);
      },
      "chat.read": (params) => {
        const { projectRoot } = expectValue<{ projectRoot: string }>(ProjectScopedRpc, params, "chat.read");
        const root = canonicalDirectory(projectRoot);
        if (!root) return emptyChatFile();
        const name = resolveGraphName(root);
        if (!name) return emptyChatFile();
        return readChatFile(root, name);
      },
      "chat.write": (params) => {
        const { projectRoot, file } = expectValue<{
          projectRoot: string;
          file: unknown;
        }>(ChatWriteRpc, params, "chat.write");
        const root = canonicalDirectory(projectRoot);
        if (!root) return { refused: "project is not a directory" };
        const name = resolveGraphName(root);
        if (!name) return { refused: "no graph file is open" };
        return writeChatFile(root, name, file);
      },
      "package.open": (params) => {
        if (params === undefined || params === null) return { cancelled: true };
        const { root } = expectValue<{ root: string }>(PackageOpenRpc, params, "package.open");
        const real = canonicalDirectory(root);
        if (!real || !isWorkflowPackageDir(real)) {
          return { refused: "that directory does not contain workflow.json" };
        }
        packageRoot = real;
        return { root: packageRoot };
      },
      "package.root": (params) => {
        expectEmptyPackageParams(params, "package.root");
        return { root: packageRoot };
      },
      "package.close": (params) => {
        expectEmptyPackageParams(params, "package.close");
        packageRoot = null;
        return { ok: true };
      },
      "package.list": (params) => {
        expectEmptyPackageParams(params, "package.list");
        const root = currentPackage();
        if (!root) return { refused: "no package is open" };
        return { root, paths: listPackageFiles(root) };
      },
      "package.read": (params) => {
        const { path } = expectValue<{ path: string }>(PackageReadRpc, params, "package.read");
        const root = currentPackage();
        if (!root) return { path, reason: "no package is open" };
        return readPackageText(root, path);
      },
      "package.write": (params) => {
        const { path, text, createOnly } = expectValue<{
          path: string;
          text: string;
          createOnly?: boolean;
        }>(PackageWriteRpc, params, "package.write");
        const root = currentPackage();
        if (!root) return { path, reason: "no package is open" };
        return writePackageText(root, path, text, createOnly === true);
      },
      "package.compile": (params) => {
        expectEmptyPackageParams(params, "package.compile");
        const root = currentPackage();
        if (!root) {
          return {
            ok: false,
            issues: [
              {
                file: "(package)",
                field: "(root)",
                message: "no package is open",
              },
            ],
          };
        }
        const compiled = compilePackage(root);
        if (!compiled.ok) return { ok: false, issues: compiled.issues };
        return { ok: true, lock: compiled.lock };
      },
      "library.importFromDir": (params) => {
        const { dir } = expectValue<{ dir: string }>(LibraryImportRpc, params, "library.importFromDir");
        return importLibraryFromDir(dir);
      },
    },
  };
}
