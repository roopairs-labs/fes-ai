source .github/lab/common.sh
bun install --frozen-lockfile > /dev/null 2>&1
cd apps/v2
t "download WebKit only" bunx playwright install --only-shell --no-progress webkit
W=$(ls -d ~/.cache/ms-playwright/webkit-*); echo "$W"; du -sm "$W"
echo "--- shared libraries the bundled WebKit cannot find on this image"
find "$W" -type f \( -name '*.so*' -o -perm -u+x \) -print0 | xargs -0 -n1 sh -c 'LD_LIBRARY_PATH=$(dirname "$0"):$(dirname "$0")/../lib:$(dirname "$0")/sys/lib ldd "$0" 2>/dev/null | grep "not found" | awk "{print \$1}"' | sort -u | tee /tmp/missing.txt
wc -l < /tmp/missing.txt | sed 's/^/LAB missing libraries: /'
find "$W" -maxdepth 3 | head -60
echo "--- what Playwright installs"
bunx playwright install-deps --dry-run webkit
ls /var/lib/apt/lists | head; du -sm /var/lib/apt/lists
t "apt-get update" sudo apt-get update
cat /tmp/lab-step.log | tail -3
echo "--- packages that hold the missing libraries"
t "apt-file install and update" "sudo apt-get install -y apt-file && sudo apt-file update"
while read -r so; do printf '%s: ' "$so"; apt-file search --regexp "/$(printf %s "$so" | sed 's/[.+]/\\&/g')$" | cut -d: -f1 | sort -u | tr '\n' ' '; echo; done < /tmp/missing.txt
echo "--- cost of the full list"
sudo apt-get clean
t "download all packages" "sudo apt-get install -y --no-install-recommends --download-only $(bunx playwright install-deps --dry-run webkit 2>/dev/null | grep -o 'apt-get install.*' | sed 's/apt-get install -y --no-install-recommends//; s/\"//g')"
du -sm /var/cache/apt/archives
t "unpack and configure all packages" bunx playwright install-deps webkit
tail -4 /tmp/lab-step.log
