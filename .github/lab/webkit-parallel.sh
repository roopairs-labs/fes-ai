source .github/lab/common.sh
t "install" bun install --frozen-lockfile
cd apps/v2
eval "$(bun -e 'import { webServer } from "./e2e/support/server.ts"; for (const [k, v] of Object.entries(webServer.env)) console.log("export " + k + "=" + JSON.stringify(v))')"
sed -i 's/^const nextConfig: NextConfig = {/const nextConfig: NextConfig = { typescript: { ignoreBuildErrors: true },/' next.config.ts; grep -c ignoreBuildErrors next.config.ts
echo "set man-db/auto-update false" | sudo debconf-communicate; sudo dpkg-reconfigure man-db
t "WebKit install and untyped build at once" "bunx playwright install --only-shell --no-progress --with-deps webkit > /tmp/pw.log 2>&1 & p=\$!; bun run build > /tmp/build.log 2>&1; b=\$?; date +%T; wait \$p; date +%T; exit \$b"
cat /tmp/lab-step.log
grep -E "Compiled|TypeScript|static pages.*in|types" /tmp/build.log
grep -E "Fetched|Processing triggers|downloaded to" /tmp/pw.log
rm -rf .next
t "untyped build alone, after" bun run build
grep -E "Compiled|TypeScript|static pages.*in|types" /tmp/lab-step.log
