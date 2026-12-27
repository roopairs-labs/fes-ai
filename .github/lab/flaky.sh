# usage: flaky.sh <variant>: repeats the CI test steps and prints every failure
bun install --frozen-lockfile > /dev/null 2>&1
export FLAKY_WT=$PWD FLAKY_OUT=/tmp/flaky
case $1 in
  random) bun .github/lab/driver.ts --round random --variant shuffle --steps a,b,c,d,e --runs 14 --seeded --seed-base "$2" --nice 0 ;;
  busy) bun .github/lab/driver.ts --round busy --variant hog --steps c,d,a,b,e --runs 5 --hog 8 --hog-nice 0 --nice 0 ;;
esac
echo "=== LAB summary"
python3 -I - <<'PY'
import json, glob, collections
fails, runs = collections.Counter(), collections.Counter()
msg = {}
for f in glob.glob('/tmp/flaky/results/*.jsonl'):
    for l in open(f):
        r = json.loads(l)
        if 'step' not in r: continue
        runs[(r['round'], r['step'], 'pass' if r['pass'] else 'FAIL')] += 1
        for x in r['failures']:
            k = (r['step'], x.get('file'), x.get('name')); fails[k] += 1
            msg.setdefault(k, (r['seed'], (x.get('message') or '')[:300].replace('\n', ' / ')))
for k, n in sorted(runs.items()): print('LAB', k, n)
for k, n in fails.most_common(): print('LAB FAIL', n, k, msg[k])
PY
