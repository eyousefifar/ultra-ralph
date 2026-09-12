/**
 * Text metrics shared across the context pipeline (inv.row12). The estimator is
 * deliberately simple (~4 chars/token) and deterministic: the dry-run preview and
 * the compiled prompt always agree because both call these functions.
 */
export function countTokens(text: string): number {
  if (text === '') return 0
  return Math.ceil(text.length / 4)
}

/** Re-exported so the forge pipeline and the prompt diff share one ceiling. */
export { MAX_DIFF_LINES } from '../prompt-studio/line-diff'
