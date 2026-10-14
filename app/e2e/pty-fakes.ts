import fs from 'node:fs'
import path from 'node:path'

/**
 * PTY harness fakes for e2e (docs/platform/pty-engine.md §6): deterministic
 * bash scripts spoken to through a REAL pty. CI never talks to real agents.
 * Every fake enables bracketed paste like a real TUI, consumes the dispatched
 * prompt's first line, and writes the output-protocol payload the driver
 * requires (ultra-output.md) before completing.
 */

export const BASH = '/bin/bash'

/** Completes via the driver's sentinel after writing a marker payload. */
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
  printf '${marker}\\ndispatched: %s\\n' "$firstline" > ultra-output.md
else
  printf '${marker}\\nno prompt\\n' > ultra-output.md
fi
echo "${marker} done"
echo "@@ULTRA:DONE@@"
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
# drain the rest of the paste: a real TUI consumes the paste as ONE event,
# but this line-based fake would otherwise "answer" with the next pasted line
# (integer timeout only: macOS /bin/bash is 3.2)
while read -t 1 -r _; do :; done
echo "Proceed with the change? [y/n]"
if read -t 30 -r answer; then
  printf '${marker}\\nanswer: %s\\n' "$answer" > ultra-output.md
else
  printf '${marker}\\nno answer\\n' > ultra-output.md
fi
echo "@@ULTRA:DONE@@"
exit 0
`,
    { mode: 0o755 },
  )
  return script
}

/** Workspace-introspecting fake: reports skill materialization + isolation.
 *  `expects` rides as argv[1] ('yes' = the skill must be present). */
export function writeFakeSkillProbe(dir: string, name: string, _expects: 'yes' | 'no'): string {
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
printf 'probe: %s\\n' "$verdict" > ultra-output.md
echo "$verdict"
echo "@@ULTRA:DONE@@"
exit 0
`,
    { mode: 0o755 },
  )
  return script
}

/** A harness that never finishes on its own (cancel/kill and round-trip tests). */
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
