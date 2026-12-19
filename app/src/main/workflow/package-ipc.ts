import { BrowserWindow, dialog, ipcMain } from 'electron'
import { Value } from '@sinclair/typebox/value'
import {
  EmptyPackageRequest,
  PackagePathRequest,
  PackageWriteRequest,
} from '../../shared/contracts/package'
import { compilePackage } from '../../shared/workflow/compiler'
import { isWorkflowPackageDir, listPackageFiles, readPackageText, writePackageText } from './package-files'

let packageRoot: string | null = null

export function currentPackageRoot(): string | null {
  return packageRoot
}

/** Register the package-file channels once. The root is chosen by a native
 *  dialog and stays in main; the renderer sends only relative paths. */
export function registerWorkflowPackageIpc(): void {
  ipcMain.handle('ultra:package-open', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Open workflow package', properties: ['openDirectory' as const] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return { cancelled: true }
    const selected = result.filePaths[0]
    if (!isWorkflowPackageDir(selected)) {
      return { refused: 'that directory does not contain workflow.json' }
    }
    packageRoot = selected
    return { root: packageRoot }
  })

  ipcMain.handle('ultra:package-root', () => ({ root: packageRoot }))

  ipcMain.handle('ultra:package-close', () => {
    packageRoot = null
    return { ok: true }
  })

  ipcMain.handle('ultra:package-list', (_event, payload: unknown) => {
    if (payload !== undefined && payload !== null && !Value.Check(EmptyPackageRequest, payload)) {
      return { refused: 'invalid list request' }
    }
    if (!packageRoot || !isWorkflowPackageDir(packageRoot)) {
      return { refused: 'no package is open' }
    }
    return { root: packageRoot, paths: listPackageFiles(packageRoot) }
  })

  ipcMain.handle('ultra:package-read', (_event, payload: unknown) => {
    if (!Value.Check(PackagePathRequest, payload)) return { path: '', reason: 'invalid read request' }
    if (!packageRoot || !isWorkflowPackageDir(packageRoot)) {
      return { path: payload.path, reason: 'no package is open' }
    }
    return readPackageText(packageRoot, payload.path)
  })

  ipcMain.handle('ultra:package-write', (_event, payload: unknown) => {
    if (!Value.Check(PackageWriteRequest, payload)) return { path: '', reason: 'invalid write request' }
    if (!packageRoot || !isWorkflowPackageDir(packageRoot)) {
      return { path: payload.path, reason: 'no package is open' }
    }
    return writePackageText(packageRoot, payload.path, payload.text, payload.createOnly === true)
  })

  ipcMain.handle('ultra:package-compile', () => {
    if (!packageRoot || !isWorkflowPackageDir(packageRoot)) {
      return { ok: false, issues: [{ file: '(package)', field: '(root)', message: 'no package is open' }] }
    }
    const compiled = compilePackage(packageRoot)
    if (!compiled.ok) return { ok: false, issues: compiled.issues }
    return { ok: true, lock: compiled.lock }
  })
}

/** Test/reset helper. Not exposed over IPC. */
export function setPackageRootForTest(root: string | null): void {
  packageRoot = root
}
