source .github/lab/common.sh
for i in 1 2 3; do clean_modules; rm -rf ~/.bun/install/cache; t "cold install, no cache #$i" bun install --frozen-lockfile; done
du -sm ~/.bun/install/cache | sed 's/^/LAB cache size MB, unpacked: /'
t "tar+zstd of the cache" "tar -C ~/.bun/install -cf - cache | zstd -T0 -3 -o /tmp/cache.tzst -f"
ls -l /tmp/cache.tzst | awk '{print "LAB cache archive bytes " $5}'
du -sm ~/.bun/install/cache/* | sort -rn | head -25
for i in 1 2; do clean_modules; t "install from a warm cache #$i" bun install --frozen-lockfile; done
for i in 1 2; do rm -rf ~/.bun/install/cache; clean_modules; t "cold, only web and backend #$i" "bun install --frozen-lockfile --filter ./apps/v2 --filter ./packages/backend"; done
du -sm ~/.bun/install/cache | sed 's/^/LAB cache size MB, web and backend only: /'
