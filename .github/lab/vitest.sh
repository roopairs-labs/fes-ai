source .github/lab/common.sh
t "install" bun install --frozen-lockfile
cd packages/backend
P="FES_ACCESS_MODE=invite_only"; D="convex/membership convex/procurement convex/serviceRequests"
sum() { grep -E "Test Files|     Tests|Duration|FAIL|timed out" /tmp/lab-step.log | head -12; }
for i in 1 2; do
  t "bun test tests #$i" "bun test tests convex/lockedPolicy.test.ts"
  t "vitest, as now #$i" "bunx vitest run"; sum
  t "vitest private, as now #$i" "$P bunx vitest run $D"; sum
  t "vitest threads #$i" "bunx vitest run --pool=threads"; sum
  t "vitest no-isolate #$i" "bunx vitest run --no-isolate"; sum
  t "vitest private no-isolate #$i" "$P bunx vitest run --no-isolate $D"; sum
  t "vitest threads no-isolate #$i" "bunx vitest run --pool=threads --no-isolate"; sum
done
