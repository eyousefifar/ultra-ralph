#!/bin/bash
# Blocks on a [y/n] question until the operator answers through the PTY.
printf '\x1b[?2004h'
echo "FAKE-ASKER ready"
if read -t 5 -r firstline; then
  printf '%s\n' "$firstline" > received-prompt.txt
else
  printf 'no prompt received\n' > received-prompt.txt
fi
while read -t 1 -r _; do :; done
echo "Proceed with the change? [y/n]"
if read -t 30 -r answer; then
  printf '%s\n' "$answer" > received-answer.txt
  printf 'answer: %s\n' "$answer"
else
  echo "no answer"
  exit 1
fi
exit 0
