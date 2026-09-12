/**
 * Mock AI patcher (inv.row11): deterministic transformation standing in for the
 * live patch model until the engine host drives real CLIs (P8). The design
 * instruction — "harden the retry step: cap at 2 attempts and always emit a
 * structured failure event" — rewrites the matching procedure line; any other
 * text gains a hardening section so the patch flow always produces a diff.
 */
export const HARDENED_RETRY_LINE =
  '3. On failure, retry at most 2 times and always emit a structured `failure` event.'

const RETRY_LINE = /3\. On failure, retry the render\./

export function mockPatch(text: string): string {
  if (RETRY_LINE.test(text)) {
    return text.replace(RETRY_LINE, HARDENED_RETRY_LINE)
  }
  return `${text}\n## Hardening\n- retry cap: 2 attempts\n- structured failure event on every retry\n`
}
