import fs from 'node:fs'
import path from 'node:path'

/**
 * PTY harness fakes for e2e. Deterministic bash scripts spoken to through a
 * real pty. Each one enables bracketed paste, records the pasted prompt, and
 * exits. Completion is the process exit.
 */

export const BASH = '/bin/bash'

/** Prints a marker, records the prompt, and exits 0. */
export function writeFakeWorker(dir: string, name: string, marker: string): string {
  const script = path.join(dir, name)
  fs.writeFileSync(
    script,
    `#!/bin/bash
printf '\\x1b[?2004h'
echo "FAKE ${marker} ready"
for _ in 1 2 3; do printf '\\rworking'; sleep 0.1; done
printf '\\r\\n'
if read -t 5 -r firstline; then
  printf '%s\\n' "$firstline" > received-prompt.txt
  printf 'dispatched: %s\\n' "$firstline"
else
  echo "no prompt"
  exit 1
fi
echo "${marker} done"
exit 0
`,
    { mode: 0o755 },
  )
  return script
}

/** Blocks on a [y/n] question until the operator answers through the pty. */
export function writeFakeAsker(dir: string, name: string, marker: string): string {
  const script = path.join(dir, name)
  fs.writeFileSync(
    script,
    `#!/bin/bash
printf '\\x1b[?2004h'
echo "FAKE ${marker} ready"
if read -t 5 -r firstline; then
  printf '%s\\n' "$firstline" > received-prompt.txt
else
  printf 'no prompt\\n' > received-prompt.txt
fi
while read -t 1 -r _; do :; done
echo "Proceed with the change? [y/n]"
if read -t 30 -r answer; then
  printf 'answer: %s\\n' "$answer"
else
  echo "no answer"
  exit 1
fi
exit 0
`,
    { mode: 0o755 },
  )
  return script
}

/** Reports a verdict on stdout, then exits. `expects` rides as argv[1]. */
export function writeFakeSkillProbe(dir: string, name: string, expects: 'yes' | 'no'): string {
  void expects
  const script = path.join(dir, name)
  fs.writeFileSync(
    script,
    `#!/bin/bash
expects="$1"
printf '\\x1b[?2004h'
echo "FAKE probe ready"
if read -t 5 -r firstline; then
  printf '%s\\n' "$firstline" > received-prompt.txt
fi
present=0
[ -f .agents/skills/skill-workspace-skill/SKILL.md ] && present=1
leaked=0
[ -d .agents/skills/skill-workspace-skill ] && [ "$present" -eq 0 ] && leaked=1
siblings=$(ls .. | grep -c '^w-' || true)
[ "$siblings" -ne 1 ] && leaked=1
if [ "$expects" = "yes" ]; then verdict="skill-file-present"; [ "$present" -eq 0 ] && verdict="skill-file-MISSING"
else verdict="isolation-ok"; [ "$leaked" -eq 1 ] && verdict="isolation-LEAK"; fi
echo "$verdict"
exit 0
`,
    { mode: 0o755 },
  )
  return script
}

/** A harness that never finishes on its own (cancel and round-trip tests). */
export function writeFakeSlow(dir: string, name: string, marker: string): string {
  const script = path.join(dir, name)
  fs.writeFileSync(
    script,
    `#!/bin/bash
printf '\\x1b[?2004h'
echo "FAKE ${marker} ready"
sleep 60
exit 0
`,
    { mode: 0o755 },
  )
  return script
}

/** Stays up until the operator writes /exit, then exits 0. */
export function writeFakeUntilExit(dir: string, name: string, marker: string): string {
  const script = path.join(dir, name)
  fs.writeFileSync(
    script,
    `#!/bin/bash
printf '\\x1b[?2004h'
echo "FAKE ${marker} ready"
if read -t 8 -r firstline; then
  printf '%s\\n' "$firstline" > received-prompt.txt
  case "$firstline" in
    */exit*) echo "${marker} done"; exit 0 ;;
  esac
fi
echo "${marker} waiting"
while read -r line; do
  case "$line" in
    */exit*) echo "${marker} done"; exit 0 ;;
  esac
done
exit 1
`,
    { mode: 0o755 },
  )
  return script
}
