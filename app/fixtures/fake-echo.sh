#!/bin/bash
# fake-echo.sh — echoes the dispatched prompt verbatim (dispatch landing +
# byte-fidelity checks, incl. multiline and emoji via bracketed paste).
printf '\x1b[?2004h'
echo "FAKE-ECHO ready"
if read -t 5 -r firstline; then
  printf 'echo: %s\n' "$firstline"
  printf '%s\n' "$firstline" > received-prompt.txt
  cat > ultra-output.md <<EOF
echo: $firstline
EOF
else
  printf 'no prompt received\n' > ultra-output.md
fi
echo "@@ULTRA:DONE@@"
exit 0
