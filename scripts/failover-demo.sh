#!/usr/bin/env bash
# Usage (Git Bash, cluster running): ./scripts/failover-demo.sh | tee evidence/03c-failover-current-code.txt
# Kill one archive-worker via the chaos endpoint while archive requests keep coming.
set -u
URL=http://localhost:8080
NS=absolvid
now() { python -c "import time;print(time.time())"; }
t0=$(now)
el() { python -c "print('%5.1f' % ($(now)-$t0))"; }
pods() { kubectl get pods -n $NS -l app=archive-worker --no-headers -o custom-columns=N:.metadata.name,P:.status.phase,R:.status.containerStatuses[0].ready,D:.metadata.deletionTimestamp,NODE:.spec.nodeName | awk '{s=$1; sub(/.*-/,"",s); st=$2; if($4!="<none>") st=st",Terminating"; if($3=="true") st=st",Ready"; printf "%s[%s@%s] ", s, st, $5}'; }

echo "# Failover: chaos endpoint deletes one archive-worker pod while an archive request is sent every ~3.5 s"
echo "# Captured $(date -u +%Y-%m-%dT%H:%MZ), kind cluster 'absolvid', current code (continuous HLS recording, 60 s clips)"
echo
echo "t=$(el)s  before: $(pods)"
k=$(curl -s -X POST $URL/api/chaos/kill-pod)
echo "t=$(el)s  POST /api/chaos/kill-pod -> $k"
killed=$(echo "$k" | python -c "import sys,json;print(json.load(sys.stdin).get('killed',''))")
kubectl logs -f -n $NS "$killed" --tail=0 > "${TMPDIR:-/tmp}/killed.log" 2>&1 &
ids=(); sent=(); cams=(cam-1 cam-2 cam-3)
last_pods=""
for i in $(seq 0 19); do
  r=$(curl -s -X POST -H 'Content-Type: application/json' -d "{\"cameraId\":\"${cams[$((i%3))]}\"}" $URL/api/archive)
  ids+=("$(echo "$r" | python -c "import sys,json;print(json.load(sys.stdin)['jobId'])")"); sent+=("$(el)")
  p=$(pods); [ "$p" != "$last_pods" ] && echo "t=$(el)s  pods: $p" && last_pods=$p
  s=$(now); while python -c "import sys;sys.exit(0 if $(now)-$s<3.5 else 1)"; do p=$(pods); [ "$p" != "$last_pods" ] && echo "t=$(el)s  pods: $p" && last_pods=$p; done
done
kubectl wait -n $NS --for=condition=Ready pod -l app=archive-worker --timeout=120s >/dev/null
echo "t=$(el)s  after: $(pods)"
echo
echo "Archive requests sent during the failover window:"
echo "sent_at  camera  status     wait_s  worker_pod"
ok=0
for i in "${!ids[@]}"; do
  j=$(curl -s $URL/api/jobs/${ids[$i]})
  line=$(echo "$j" | python -c "
import sys,json,datetime as d
j=json.load(sys.stdin)
c=d.datetime.fromisoformat(j['created_at'].replace('Z','+00:00')); u=d.datetime.fromisoformat(j['updated_at'].replace('Z','+00:00'))
print(j['camera_id'], j['status'], '%6.1f'%(u-c).total_seconds(), sep='  ')")
  w=$(curl -s $URL/api/archived | python -c "import sys,json;print(next((a['worker_pod'] for a in json.load(sys.stdin) if a['job_id']=='${ids[$i]}'),'-'))")
  echo "  ${sent[$i]}s  $line  $w"
  echo "$line" | grep -q COMPLETED && ok=$((ok+1))
done
echo
echo "Completed: $ok / ${#ids[@]}"
echo
echo "Last log lines of the killed pod ($killed), captured with kubectl logs -f:"
grep -v "^$" "${TMPDIR:-/tmp}/killed.log" | tail -4 | cut -c1-220 | sed 's/^/  /'
