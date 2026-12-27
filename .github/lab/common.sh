# shared helpers: every measurement prints one line that starts with LAB
set -uo pipefail
nproc; free -m | sed -n 2p; uptime
t() { # t <label> <command...>  runs it quietly, prints seconds and exit code
  local label=$1; shift
  local a b; a=$(date +%s.%N)
  bash -c "$*" > /tmp/lab-step.log 2>&1; local rc=$?
  b=$(date +%s.%N)
  printf 'LAB %-46s %6.1f s  exit %s\n' "$label" "$(echo "$b - $a" | bc)" "$rc"
  if [ $rc -ne 0 ]; then tail -40 /tmp/lab-step.log; fi
}
clean_modules() { rm -rf node_modules apps/*/node_modules packages/*/node_modules; }
