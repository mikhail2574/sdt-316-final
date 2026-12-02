# Runbook — AbsolvID Video Archive Platform

This document covers: how to deploy, how to roll back, and the first three things to check when it stops working.

---

## Deploy

### Prerequisites check

```bash
kind version        # >= 0.23
kubectl version     # >= 1.29
terraform version   # >= 1.6
docker info         # daemon running
```

### Full deploy from scratch

```bash
# 1. Clone
git clone https://github.com/YOUR_USERNAME/sdt-316-final && cd sdt-316-final

# 2. Provision infrastructure
cd terraform && terraform init && terraform apply -auto-approve && cd ..

# 3. Load images into kind (no registry needed)
for svc in stream-simulator archive-worker api-gateway frontend; do
  docker build -t absolvid-$svc:local services/$svc
  kind load docker-image absolvid-$svc:local --name absolvid
done

# 4. Patch manifests for local images
# (edit k8s/06-*.yaml .. k8s/09-*.yaml: change imagePullPolicy to Never, image to absolvid-<svc>:local)

# 5. Apply
kubectl apply -f k8s/
kubectl rollout status deployment -n absolvid --timeout=180s

# 6. Port-forward
kubectl port-forward -n absolvid svc/frontend    8080:80  &
kubectl port-forward -n absolvid svc/api-gateway 3000:3000 &
```

Open http://localhost:8080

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
- `archive-worker` crashing → Kafka or PostgreSQL not reachable. Check those pods first.
- `stream-simulator` crashing → ffmpeg not installed (should be in image) or `/data/segments` volume not mounted.

### 2. Is Kafka healthy?

```bash
kubectl exec -n absolvid deploy/kafka -- \
  kafka-topics.sh --bootstrap-server localhost:9092 --list
```

Should list `stream-segments`, `archive-requests`, `job-updates`. If command hangs — Kafka is not ready. Check Zookeeper:

```bash
kubectl logs -n absolvid deploy/zookeeper --tail=30
```

Restart Kafka if needed:

```bash
kubectl rollout restart deployment/kafka -n absolvid
```

**Consumer lag** — check if archive-workers are falling behind:

```bash
kubectl exec -n absolvid deploy/kafka -- \
  kafka-consumer-groups.sh --bootstrap-server localhost:9092 \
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

If `postgres-pvc` is `Pending` — the StorageClass may not exist on this cluster. For kind, use `standard`.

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
| stream-simulator | `GET :3001/health` | `{"status":"ok"}` |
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

```bash
# Stop port-forwards
kill %1 %2

# Destroy everything
cd terraform && terraform destroy -auto-approve
```

This deletes the kind cluster and all data. Save any needed evidence (screenshots, terminal output) before running.
