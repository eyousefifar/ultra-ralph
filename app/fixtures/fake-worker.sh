#!/bin/bash
# fake-worker.sh — deterministic PTY harness (docs/platform/pty-engine.md §6):
# enables bracketed paste like a real TUI, spins, consumes the dispatched
# prompt's first line, writes the output-protocol payload, then completes via
# the driver's sentinel. CI never talks to real agents.
printf '\x1b[?2004h'
echo "FAKE-WORKER ready"
for _ in 1 2 3; do printf '\rworking…'; sleep 0.15; done
printf '\r\n'
if read -t 5 -r firstline; then
  printf '%s\n' "$firstline" > received-prompt.txt
  cat > ultra-output.md <<EOF
fake worker output
dispatched: $firstline
EOF
else
  printf 'no prompt received\n' > received-prompt.txt
  printf 'no prompt\n' > ultra-output.md
fi
echo "done"
echo "@@ULTRA:DONE@@"
exit 0
