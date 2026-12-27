source .github/lab/common.sh
t "install" bun install --frozen-lockfile
for i in 1 2; do
  (cd apps/v2 && rm -rf .next next-env.d.ts && t "next typegen #$i" bunx next typegen && t "web tsc #$i" bunx tsc --noEmit)
  (cd packages/backend && t "backend tsc #$i" bunx tsc -p convex --noEmit)
  (cd packages/connectors && t "connectors tsc #$i" bunx tsc -p . --noEmit)
  (cd apps/v2 && t "web tests #$i" bun test)
  t "all of the above at once #$i" "(cd apps/v2 && bunx next typegen && bunx tsc --noEmit) & a=\$!; (cd packages/backend && bunx tsc -p convex --noEmit) & b=\$!; (cd packages/connectors && bunx tsc -p . --noEmit && bun test) & c=\$!; (cd apps/v2 && bun test) & d=\$!; wait \$a && wait \$b && wait \$c && wait \$d"
done
(cd apps/v2 && bunx tsc --noEmit --extendedDiagnostics | grep -E "Files|Lines|time|Memory")
