#!/bin/bash
# Deterministic PTY harness. Enables bracketed paste, records the pasted
# prompt, prints a line, and exits. Completion is the process exit.
printf '\x1b[?2004h'
echo "FAKE-WORKER ready"
for _ in 1 2 3; do printf '\rworking…'; sleep 0.15; done
printf '\r\n'
if read -t 5 -r firstline; then
  printf '%s\n' "$firstline" > received-prompt.txt
  printf 'dispatched: %s\n' "$firstline"
else
  printf 'no prompt received\n' > received-prompt.txt
  echo "no prompt"
  exit 1
fi
echo "done"
exit 0
