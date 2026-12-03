# Runbook — AbsolvID Video Archive Platform

This document covers: how to deploy, how to roll back, and the first three things to check when it stops working.

---

## Deploy

### Prerequisites check

```bash
kind version        # >= 0.23, must be on PATH (Terraform calls it)
kubectl version     # >= 1.29
terraform version   # >= 1.6
docker info         # daemon running, >= 6 GB memory for Docker
```

### Full deploy from scratch

```powershell
git clone https://github.com/mikhail2574/sdt-316-final; cd sdt-316-final
./scripts/start.ps1          # does all steps below and opens http://localhost:8080
```

Redeploy one service after a code change: `./scripts/start.ps1 -Service <name>`.

The same steps by hand:

```bash
# 1. Provision infrastructure (two steps: the kubernetes provider
#    cannot be configured until the kind cluster exists)
cd terraform
terraform init
terraform apply -target=null_resource.kubeconfig_update   # kind cluster: 1 control-plane + 2 workers
terraform apply                                           # namespace, ConfigMap, Secret, volumes
cd ..

# 2. Build images and load them into kind (no registry needed)
for svc in stream-simulator archive-worker api-gateway frontend; do
  docker build -t absolvid-$svc:local services/$svc
  kind load docker-image absolvid-$svc:local --name absolvid
done

# 3. Deploy workloads (k8s/ holds only workloads; Terraform owns namespace/config/volumes)
kubectl apply -f k8s/
kubectl rollout status deployment -n absolvid --timeout=300s
```

Open http://localhost:8080 (kind maps host port 8080 to the frontend NodePort 30080).

---

## Roll back a deployment

```bash
# See rollout history (e.g. for archive-worker)
kubectl rollout history deployment/archive-worker -n absolvid

# Roll back to previous revision
kubectl rollout undo deployment/archive-worker -n absolvid

# Confirm rollback
kubectl rollout status deployment/archive-worker -n absolvid
```

For a full rollback to a previous Git commit:

```bash
git checkout <previous-sha>
# rebuild images, reload into kind, kubectl apply -f k8s/
```

---

## Scaling

```bash
# Scale archive-workers up for heavy load
kubectl scale deployment archive-worker -n absolvid --replicas=3

# Scale back down
kubectl scale deployment archive-worker -n absolvid --replicas=2
```

---

## First three things to check when it stops working

### 1. Are the pods running?

```bash
kubectl get pods -n absolvid
```

Expected: all pods `Running` or `Completed` (init). If a pod is in `CrashLoopBackOff` or `Error`:

```bash
kubectl describe pod <pod-name> -n absolvid   # look at Events section
kubectl logs <pod-name> -n absolvid           # last 100 lines
kubectl logs <pod-name> -n absolvid --previous  # logs from crashed container
```

Common causes:
- `archive-worker` not ready → Kafka or PostgreSQL not reachable. Check those pods first.
- `stream-simulator` not ready → an ffmpeg feed keeps exiting; its logs show the ffmpeg error. A camera tile showing "No signal" means its playlist is missing: `kubectl exec -n absolvid deploy/stream-simulator -- ls /data/segments`.
- Job fails with "No footage recorded" → the camera's feed is not writing segments (see above).

### 2. Is Kafka healthy?

```bash
kubectl exec -n absolvid deploy/kafka -- \
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:9092 --list
```

Should list `archive-requests` and `job-updates` (plus Kafka's internal `__consumer_offsets`). If command hangs — Kafka is not ready (KRaft mode, no ZooKeeper).

Restart Kafka if needed:

```bash
kubectl rollout restart deployment/kafka -n absolvid
```

**Consumer lag** — check if archive-workers are falling behind:

```bash
kubectl exec -n absolvid deploy/kafka -- \
  /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
  --group archive-workers --describe
```

### 3. Is PostgreSQL accepting connections?

```bash
kubectl exec -n absolvid deploy/postgres -- \
  pg_isready -U absolvid
```

If not ready:

```bash
kubectl logs -n absolvid deploy/postgres --tail=50
```

Check that the PVC is bound:

```bash
kubectl get pvc -n absolvid
```

`postgres-pvc` stays `Pending` until the postgres pod is scheduled (kind's `standard` class binds on first use). `segments-pvc` and `archive-pvc` bind to the static PVs `absolvid-segments` / `absolvid-archive` that Terraform creates; if they are `Pending`, check `kubectl get pv`.

---

## Logs of a running container

```bash
# Follow live logs
kubectl logs -n absolvid -l app=archive-worker -f

# Specific pod
kubectl logs -n absolvid <pod-name>

# Previous (crashed) instance
kubectl logs -n absolvid <pod-name> --previous
```

---

## Health endpoints

| Service | Endpoint | Expected |
|---------|----------|---------|
| stream-simulator | `GET :3001/ready` | `{"status":"ready","running":3}` |
| archive-worker | `GET :3002/health` | `{"status":"ok","pod":"..."}` |
| api-gateway | `GET :3000/health` | `{"status":"ok"}` |
| frontend | `GET :80/health` | `ok` (plain text) |

Quick check from inside the cluster:

```bash
kubectl exec -n absolvid deploy/api-gateway -- \
  wget -qO- http://archive-worker:3002/health
```

---

## Teardown

`./scripts/stop.ps1` does both steps:

```bash
# 1. Delete workloads first: their pods hold the PVCs, and the
#    pvc-protection finalizer blocks terraform destroy until they are gone
kubectl delete -f k8s/ --wait

# 2. Destroy volumes, config, namespace and the kind cluster
cd terraform && terraform destroy -auto-approve
```

This deletes the kind cluster and all data. Save any needed evidence (screenshots, terminal output) before running.
