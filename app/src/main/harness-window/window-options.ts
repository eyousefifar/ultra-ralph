import type { BrowserWindowConstructorOptions } from 'electron'
import type { UiOpenInputT } from '../../shared/contracts/ui'
import { HARNESS_WINDOW_LIMITS, sanitizeWindowSize } from './policy'

/**
 * Sandboxed window configuration. The only preload is the minimal harness
 * bridge; there is no app preload, Node, webview or shared session.
 */
export function harnessBrowserWindowOptions(
  input: UiOpenInputT,
  partition: string,
  preload: string,
): BrowserWindowConstructorOptions {
  const size = sanitizeWindowSize(input.width, input.height)
  return {
    title: input.title,
    width: size.width,
    height: size.height,
    minWidth: HARNESS_WINDOW_LIMITS.minWidth,
    minHeight: HARNESS_WINDOW_LIMITS.minHeight,
    maxWidth: HARNESS_WINDOW_LIMITS.maxWidth,
    maxHeight: HARNESS_WINDOW_LIMITS.maxHeight,
    resizable: input.resizable ?? true,
    show: false,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
    },
  }
}
