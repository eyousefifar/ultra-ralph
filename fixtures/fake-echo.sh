#!/bin/bash
# Echoes the dispatched prompt, then exits. No payload file and no sentinel.
printf '\x1b[?2004h'
echo "FAKE-ECHO ready"
if read -t 5 -r firstline; then
  printf 'echo: %s\n' "$firstline"
  printf '%s\n' "$firstline" > received-prompt.txt
else
  echo "no prompt received"
  exit 1
fi
exit 0
