# Write-up — AbsolvID Video Archive Platform

**Course:** SDT-316 Infrastructure & DevOps · **Student:** Mykhailo Naumenko · **Track:** local (kind)
**Repository:** https://github.com/mikhail2574/sdt-316-final

Raw output for every section is in `evidence/`. All of it comes from one run on 2026-12-02/03: a kind cluster with Kubernetes v1.37.0, 1 control-plane node and 2 workers, on Docker Desktop (WSL2).

| File | Content |
|------|---------|
| `00-ci-green-run.txt`, `00-ci-red-runs.txt` | GitHub Actions runs |
| `01-terraform-apply.txt` | cluster + base resources (2-step apply) |
| `02-e2e-archive.txt` | one archive request end to end, with `ffprobe` of the stored video |
| `03-failover.txt` | final failover run; `03a`/`03b` are the two runs before the fixes |
| `04-terraform-plan-no-changes.txt` | `terraform plan` → No changes |
| `05-cluster-state.txt` | nodes, pods, volumes and DB counts before teardown |
| `06-terraform-destroy.txt` | `terraform destroy` (+ `06a`: workloads deleted to release PVCs) |

**After this run** the application was simplified: cameras now record continuously as HLS and the UI plays them live; an archive is the last 60 s of that recording; unused S3/MinIO code, the unused `stream-segments` topic and eslint were removed (docker-compose was rewritten for the new design, see §10); the API rejects unknown cameras and no longer returns DB errors; `scripts/start.ps1` / `stop.ps1` wrap the steps below. The Kafka/failover design measured in §5 is unchanged, and §5 now includes a re-run on the current code.

---

## 1. CI/CD pipeline

Workflow: `.github/workflows/ci.yml`, runs on every push to `main` / `feat/**` and on pull requests to `main`.

| Stage | Jobs | Gate |
|-------|------|------|
| Lint | `tsc --noEmit` for 4 services | — |
| Test | Jest / Vitest (4 services) | needs Lint |
| Validate | `kubeconform -strict` on `k8s/`, `terraform validate` | needs Lint |
| Build | multi-stage Docker build, push to GHCR (`sha-*`, `latest`) | needs Test, `main` only |

### Red run

Run: https://github.com/mikhail2574/sdt-316-final/actions/runs/46979478895 (PR #1, 2026-12-02)

All four Lint jobs failed at `npm ci`, so Test, Validate and Build were skipped:

```
npm error code ERESOLVE
npm error While resolving: @typescript-eslint/eslint-plugin@7.18.0
npm error Found: eslint@9.39.5
npm error Could not resolve dependency:
npm error peer eslint@"^8.56.0" from @typescript-eslint/eslint-plugin@7.18.0
##[error]Process completed with exit code 1.
```

**Cause:** `eslint@^9` conflicts with `@typescript-eslint/*@7`, which only supports eslint 8.
**Fix:** `@typescript-eslint/*` upgraded to `^8`. The pipeline worked as intended: a broken dependency tree blocked every later stage, so nothing was built or pushed.

A second red run, https://github.com/mikhail2574/sdt-316-final/actions/runs/46983619682 (commit `ac099c2`), still failed at `npm ci`. This time the cause was `lock file's picomatch@2.3.2 does not satisfy picomatch@4.0.7`: lock files written on Windows are rejected by npm on Linux. They were regenerated in a `node:20` Linux container (§2 #2).

### Green run

Run: https://github.com/mikhail2574/sdt-316-final/actions/runs/46987422397 (commit `826a9e1`, 47 s, `evidence/00-ci-green-run.txt`)

```
✓ Lint frontend               ✓ Validate Terraform
✓ Lint (stream-simulator)     ✓ Validate K8s Manifests
✓ Lint (api-gateway)          ✓ Test (stream-simulator)
✓ Lint (archive-worker)       ✓ Test (api-gateway)
                              ✓ Test (archive-worker)
- Build & Push Images         (skipped: runs on main only)
```

---

## 2. Problems found and fixed while making it run

The first real deployment exposed problems that unit tests and `terraform validate` could not catch:

| # | Problem | Effect | Fix |
|---|---------|--------|-----|
| 1 | `.gitignore` had `*.ts` (meant for video segments) | no TypeScript source in the repository | un-ignore `services/*/src/**` |
| 2 | lock files invalid on Linux (optional peer `picomatch`) | `npm ci` fails in Docker and CI | regenerated in `node:20` container |
| 3 | `k8s/04-kafka.yaml` used `bitnami/*` images, no longer on Docker Hub | Kafka never starts | `apache/kafka:3.7.0` in KRaft mode |
| 4 | `ReadWriteMany` PVCs on kind's provisioner | volumes never bind | static hostPath PVs on a host folder mounted into both workers |
| 5 | `k8s/00–03` duplicated Terraform's namespace, config, secret and PVCs | drift, so no "No changes" plan | removed; Terraform owns them |
| 6 | kubelet 1.37 refuses cgroup v1 (Docker Desktop WSL2) | cluster creation fails | `failCgroupV1: false` in `kind-config.yaml` |
| 7 | destroy provisioner referenced `var`; `grep` in `local-exec` | invalid config; fails under `cmd.exe` | `self.triggers`; plain commands |
| 8 | `upsertJob` omitted `camera_id` (NOT NULL is checked before `ON CONFLICT`) | **every job failed at LISTING** | pass `cameraId` on every upsert |
| 9 | SSE route never registered clients; both gateways shared one consumer group | **UI received no events** | `onSseClient` hook; one group per replica |
| 10 | nginx had no `/api` proxy | UI could not reach the API | `nginx.conf` with an SSE-safe proxy |
| 11 | no font in the image for ffmpeg `drawtext` | **no segments generated** | `fontconfig font-dejavu` |
| 12 | HTTP server started after DB/Kafka; subscribe to a missing topic | liveness restarts, gateway crash | listen first; create topics via admin |
| 13 | topology spread counted the tainted control-plane | every rolling update stuck `Pending` | `nodeTaintsPolicy: Honor` |
| 14 | worker ignored SIGTERM (Node as PID 1), 30 s Kafka session | 17–30 s stall after failover | graceful shutdown, 10 s session (see §5) |
| 15 | `terraform destroy` while pods still mount the PVCs | destroy hangs on `pvc-protection` | delete workloads first (runbook) |

---

## 3. Terraform apply

Two steps, because the `kubernetes` provider cannot be configured until the cluster exists:

```
terraform apply -target=null_resource.kubeconfig_update   ->  Apply complete! Resources: 2 added   (71 s)
terraform apply                                           ->  Apply complete! Resources: 8 added
```

Result: 3 nodes `Ready` (`absolvid-worker` in zone-a, `absolvid-worker2` in zone-b), namespace, ConfigMap, Secret, 2 RWX volumes `Bound`, and the postgres PVC.

---

## 4. Terraform — `No changes` plan

Run after `apply`, `kubectl apply -f k8s/`, several rollouts and the failover test (`evidence/04-terraform-plan-no-changes.txt`):

```
kubernetes_persistent_volume_claim.shared["segments"]: Refreshing state... [id=absolvid/segments-pvc]
kubernetes_persistent_volume_claim.shared["archive"]: Refreshing state... [id=absolvid/archive-pvc]

No changes. Your infrastructure matches the configuration.
```

---

## 5. Failover demonstration

**Setup:** 2 `archive-worker` replicas, one per worker node (`topologySpreadConstraints` on `kubernetes.io/hostname`), with `PodDisruptionBudget minAvailable: 1`. The workers share Kafka consumer group `archive-workers`, and the topic has 2 partitions.
**Procedure:** `POST /api/chaos/kill-pod` (the UI's "Simulate a pod failure" button) deletes a random worker. An archive request is sent every ~3.5 s for 70 s, and pod state is sampled every second.

Final run (`evidence/03-failover.txt`):

| Event | Time after kill |
|-------|-----------------|
| Replacement pod created | 0.0 s |
| Replacement pod `Running` | 1.4 s |
| Killed pod left the consumer group and exited (SIGTERM handled) | 5.0 s |
| Replacement pod `Ready` | 22.8 s |
| **Archive requests completed / sent** | **20 / 20** |
| **Longest wait for a request** | **2.3 s** (all others ≤ 0.6 s) |

The same test before the fixes in §2 #14:

| Run | Killed pod gone after | Requests completed | Longest wait |
|-----|-----------------------|--------------------|--------------|
| `03a` no SIGTERM handling | 31.6 s (SIGKILL) | 20 / 20 | 22.6 s |
| `03b` SIGTERM handling only | 25.9 s | 20 / 20 | 30.5 s |
| `03` SIGTERM + 10 s session timeout | 5.0 s | 20 / 20 | 2.3 s |

Re-run on the current code (continuous HLS recording, 60 s clips) on 2026-12-10 with `scripts/failover-demo.sh` (`evidence/03c-failover-current-code.txt`):

| Event | Time after kill |
|-------|-----------------|
| Replacement pod created (`Pending` on the same node) | 2.1 s |
| Killed pod left the consumer group and was gone | 4.1 s |
| Replacement pod `Ready` | 8.5 s |
| **Archive requests completed / sent** | **20 / 20** |
| **Longest wait for a request** | **1.8 s** |

No request was lost in any run. The offset is committed only after a job finishes, so unfinished work is re-delivered.

**End to end** (`evidence/02-e2e-archive.txt`): one request went `PENDING → PROCESSING → LISTING → DOWNLOADING → CONVERTING → UPLOADING → STORING → COMPLETED` in 0.5 s. All 8 events reached the browser over SSE. The stored file is H.264, 640×360, 10.0 s (`ffprobe`). By teardown, `archive_jobs` held 62 jobs, all `COMPLETED`.

---

## 6. Terraform — `destroy`

```
kubectl delete -f k8s/                      # releases the PVCs held by running pods
terraform destroy -auto-approve
...
kubernetes_namespace.absolvid: Destruction complete after 13s
null_resource.kind_cluster (local-exec): Deleted nodes: ["absolvid-control-plane" "absolvid-worker2" "absolvid-worker"]
Destroy complete! Resources: 10 destroyed.
```

The first attempt waited 7 minutes on the three PVCs because the workloads were still running (§2 #15). After `kubectl delete -f k8s/` it finished on its own. `kind get clusters` afterwards: `No kind clusters found.`

---

## 7. Single points of failure

| Component | Failure impact | Production fix |
|-----------|---------------|----------------|
| Kafka (1 broker, KRaft, `emptyDir`) | No new jobs or status updates until restart. Topic data is lost on pod restart. | 3 brokers, replication factor 3, persistent volumes (Strimzi or MSK) |
| PostgreSQL (1 pod) | Job history and video metadata unavailable until restart. Data survives on the PVC. | Managed DB with standby (RDS Multi-AZ) or Patroni |
| Shared volumes (hostPath on one host folder) | Segments and archive live on the single machine running kind | NFS / EFS / CephFS |
| stream-simulator (1 replica) | No new segments. Existing segments can still be archived. | One ingest pod per camera |
| kind control-plane (1 node) | No scheduling or self-healing while down. Running pods keep serving. | Managed Kubernetes with an HA control plane |

Not single points of failure (measured in §5): `archive-worker` (2 replicas, one per node, PDB). Also redundant: `api-gateway` (2 replicas) and `frontend` (2 replicas).

---

## 8. Cost estimate (AWS equivalent, eu-west-1, on-demand, per month)

| Resource | Size | ≈ USD |
|----------|------|-------|
| EKS control plane | 1 cluster | 73 |
| EC2 worker nodes | 2 × t3.medium | 67 |
| RDS PostgreSQL | db.t3.micro, Multi-AZ, 20 GB | 31 |
| Amazon MSK | 2 × kafka.t3.small + storage | 76 |
| Application Load Balancer | 1 | 22 |
| EBS / EFS (volumes) + ECR | 9 GB + 4 images | 3 |
| **Total** | | **≈ 270** |

These are approximate list prices. Check them in the AWS Pricing Calculator before you rely on them.
**First cut:** run Kafka in the cluster instead of MSK (−≈ 76). **Second cut:** stop the dev environment outside working hours (−≈ 40 % of EC2 cost).

---

## 9. Tests

| Service | Framework | Tests |
|---------|-----------|-------|
| api-gateway | Jest + supertest | 27 |
| archive-worker | Jest | 17 |
| stream-simulator | Jest + supertest | 12 |
| frontend | Vitest | 25 |
| **Total** | | **81** |

All 81 tests pass (current code). They cover the HTTP layer through dependency injection (`createApp(deps)`). Bugs 8–14 in §2 sit in the wiring between services, which unit tests do not exercise. They were found only by running the system in §3–§5.

## 10. Containers: image sizes and docker-compose

All four images are multi-stage (`node:20-alpine` builder → `node:20-alpine` / `nginx:1.27-alpine` runtime), run as uid 1001 (`appuser`), and have a `.dockerignore` for `node_modules`, `dist` and test output. Sizes as reported by `docker image ls` (`evidence/07-docker-compose.txt`):

| Image | Size | What it is made of |
|-------|------|--------------------|
| `absolvid-frontend` | 74.6 MB | nginx on Alpine + the built static UI. Node and the 200 MB of build dependencies stay in the builder stage |
| `absolvid-api-gateway` | 295 MB | Node 20 Alpine runtime (most of it) + 37 MB production `node_modules` (`@kubernetes/client-node`, kafkajs, pg) |
| `absolvid-archive-worker` | 399 MB | as above + **ffmpeg and its codec libraries** (`apk add ffmpeg`, ~128 MB in `/usr/lib`) |
| `absolvid-stream-simulator` | 424 MB | as above + ffmpeg + 3.8 MB of demo footage |

What brought them down: multi-stage builds (TypeScript, devDependencies and the Vite build never reach the runtime), `npm ci --omit=dev`, Alpine instead of Debian bases, and serving the UI from nginx instead of Node. The next cut would be a distroless or `node:20-alpine` image with a static ffmpeg build containing only the H.264/MPEG-TS codecs, or moving the API to a single-binary runtime. The ffmpeg images are big because of what they do, not because of what was left in them.

**docker-compose.yml** brings the same six containers up locally with one command: `cp .env.example .env`, set a password, then `docker compose up --build -d --wait`, and the UI is on http://localhost:8080. The configuration is the same as the Terraform ConfigMap and Secret, passed as environment variables; the only per-machine value, `POSTGRES_PASSWORD`, comes from the git-ignored `.env`. Named volumes hold the database, segments and archive, so data survives `docker compose down`; `down -v` deletes it. Every service has a health check, and `depends_on: condition: service_healthy` starts the API and the worker only once Postgres and Kafka answer. Compose runs one archive-worker: failover is shown on Kubernetes, not here.

Measured: first run ~4.5 min (base images pulled and four images built), later runs ~80 s, most of it Kafka start-up. In `evidence/07-docker-compose.txt` an archive request goes end to end: job `COMPLETED`, a 60 s / 3.2 MB `.mp4` served by nginx, live HLS playlist 200.
