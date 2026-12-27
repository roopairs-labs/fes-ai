source .github/lab/common.sh
t "install" bun install --frozen-lockfile
cd apps/v2
eval "$(bun -e 'import { webServer } from "./e2e/support/server.ts"; for (const [k, v] of Object.entries(webServer.env)) console.log("export " + k + "=" + JSON.stringify(v))')"
env | grep -c NEXT_PUBLIC
cp next.config.ts /tmp/next.config.ts
notypes() { sed 's/^const nextConfig: NextConfig = {/const nextConfig: NextConfig = { typescript: { ignoreBuildErrors: true },/' /tmp/next.config.ts > next.config.ts; grep -c ignoreBuildErrors next.config.ts; }
for i in 1 2; do
  cp /tmp/next.config.ts next.config.ts; rm -rf .next; t "build with typecheck #$i" bun run build; grep -E "Compiled|TypeScript|static pages.*in" /tmp/lab-step.log
  notypes; rm -rf .next; t "build without typecheck #$i" bun run build; grep -E "Compiled|TypeScript|static pages.*in|types" /tmp/lab-step.log
done
rm -rf .next
t "WebKit install alone" bunx playwright install --only-shell --no-progress --with-deps webkit
echo "--- both at once needs a machine without the packages: see webkit-parallel"
