#!/bin/bash
# fake-asker.sh — blocks on a [y/n] question until the OPERATOR answers through
# the real PTY path (the e2e drives it via the term.input dev hook). Proves
# user keystrokes reach the harness and its answer flows back out.
printf '\x1b[?2004h'
echo "FAKE-ASKER ready"
if read -t 5 -r firstline; then
  printf '%s\n' "$firstline" > received-prompt.txt
else
  printf 'no prompt received\n' > received-prompt.txt
fi
echo "Proceed with the change? [y/n]"
if read -t 20 -r answer; then
  printf '%s\n' "$answer" > received-answer.txt
  cat > ultra-output.md <<EOF
fake asker output
answer: $answer
EOF
else
  printf 'no answer\n' > ultra-output.md
fi
echo "@@ULTRA:DONE@@"
exit 0
