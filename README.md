# AbsolvID — Video Archive Platform

> **SDT-316 Final Project — Infrastructure & DevOps**  
> Application logic adapted from *AbsolutVideoService* (personal GitLab, Video Systems course).  
> All DevOps work — Dockerfile, pipeline, Terraform, Kubernetes manifests — is new, written for this course.

A cloud-native video surveillance archive platform. Three simulated camera streams. Click **Archive** — watch Kafka queue the job, ffmpeg convert `.ts → .mp4`, the result land in PostgreSQL. Click **Kill Pod** — watch Kubernetes self-heal in under 30 seconds.

---

## Architecture

```
┌───────────────────────────────────────────────────────────────────┐
│                       Browser (React SPA)                          │
│   3 stream cards (Canvas)  │  Pipeline monitor (SSE)  │  Chaos 🐒 │
└───────────────────────────────────┬───────────────────────────────┘
                                    │ REST + SSE
                         ┌──────────▼──────────┐
                         │     api-gateway      │  ×2 replicas
                         │  Express + K8s API   │  NodePort :30000
                         └──┬─────────────┬────┘
               Kafka         │             │ Kafka
         archive-requests    ▼             ▲ job-updates
                    ┌──────────────┐       │
                    │   archive-   │  ×2 replicas  ← chaos target
                    │    worker    │
                    │  .ts→.mp4    │
                    └──┬─────┬────┘
                       │     │
                  PVC  │  PostgreSQL  (metadata + job status)
              (video   │  (archived_videos, archive_jobs tables)
               files)  │
                    ┌──▼────────────┐
                    │stream-simulator│  ×1 replica
                    │ ffmpeg lavfi   │
                    │ → .ts segments │
                    └───────────────┘
                    Kafka: stream-segments
```

**Message flow for one archive operation:**

```
User clicks Archive
  → POST /api/archive  (api-gateway)
  → Kafka topic: archive-requests  { jobId, cameraId }
  → archive-worker picks up message
      LISTING   → lists .ts files on PVC
      DOWNLOADING → copies to /tmp/work
      CONVERTING → ffmpeg concat .ts → .mp4
      UPLOADING  → writes .mp4 to PVC
      STORING   → INSERT into PostgreSQL
      COMPLETED → Kafka topic: job-updates
  → api-gateway SSE → browser
  → "DB Results" tab updates
```

---

## Quick start — Docker Compose (no Kubernetes needed)

```bash
git clone https://github.com/YOUR_USERNAME/sdt-316-final
cd sdt-316-final
docker compose up --build
```

| Service | URL |
|---------|-----|
| Frontend UI | http://localhost:8080 |
| API Gateway | http://localhost:3000 |
| MinIO console | http://localhost:9001 (minioadmin / minioadmin123) |

> The stream-simulator starts generating `.ts` segments every 30 s automatically.  
> Click **Archive** on any stream card to trigger the full pipeline.

---

## Kubernetes — local track (kind)

### Prerequisites

| Tool | Install |
|------|---------|
| Docker Desktop | https://docs.docker.com/desktop/ |
| kind | `winget install Kubernetes.kind` or https://kind.sigs.k8s.io |
| kubectl | `winget install Kubernetes.kubectl` |
| Terraform ≥ 1.6 | https://developer.hashicorp.com/terraform/install |

### Step 1 — Provision cluster with Terraform

```bash
cd terraform
terraform init
terraform plan          # review: cluster + namespace + configmap + secret + PVCs
terraform apply -auto-approve
```

Expected output:
```
null_resource.kind_cluster: Creating...
kubernetes_namespace.absolvid: Creating...
kubernetes_config_map.app_config: Creating...
...
Apply complete! Resources: 7 added, 0 changed, 0 destroyed.

Outputs:
  cluster_name     = "absolvid"
  frontend_url     = "http://localhost:30080"
  api_url          = "http://localhost:30000"
```

### Step 2 — Build and push images

If you want to use your own registry (replace `YOUR_USERNAME`):

```bash
# Build all four images
docker build -t ghcr.io/YOUR_USERNAME/absolvid-stream-simulator:latest services/stream-simulator
docker build -t ghcr.io/YOUR_USERNAME/absolvid-archive-worker:latest   services/archive-worker
docker build -t ghcr.io/YOUR_USERNAME/absolvid-api-gateway:latest      services/api-gateway
docker build -t ghcr.io/YOUR_USERNAME/absolvid-frontend:latest         services/frontend

# Push (requires: echo $CR_PAT | docker login ghcr.io -u USERNAME --password-stdin)
docker push ghcr.io/YOUR_USERNAME/absolvid-stream-simulator:latest
docker push ghcr.io/YOUR_USERNAME/absolvid-archive-worker:latest
docker push ghcr.io/YOUR_USERNAME/absolvid-api-gateway:latest
docker push ghcr.io/YOUR_USERNAME/absolvid-frontend:latest
```

Or load directly into kind (no push needed):

```bash
for svc in stream-simulator archive-worker api-gateway frontend; do
  docker build -t absolvid-$svc:local services/$svc
  kind load docker-image absolvid-$svc:local --name absolvid
done
# Then change imagePullPolicy to Never and image to absolvid-<svc>:local in k8s/*.yaml
```

### Step 3 — Deploy

```bash
# Patch image references if using GHCR
sed -i 's|GITHUB_USER|YOUR_USERNAME|g' k8s/*.yaml

kubectl apply -f k8s/
kubectl rollout status deployment -n absolvid --timeout=120s
```

### Step 4 — Open the UI

```bash
kubectl port-forward -n absolvid svc/frontend    8080:80  &
kubectl port-forward -n absolvid svc/api-gateway 3000:3000 &
```

Open http://localhost:8080

### Teardown (required for submission)

```bash
cd terraform && terraform destroy -auto-approve
```

Output excerpt saved to `docs/terraform-destroy.txt` for the write-up.

---

## CI/CD Pipeline

`.github/workflows/ci.yml` — triggered on every push and pull request.

| Job | Runs when | What it does |
|-----|-----------|-------------|
| lint | always | `tsc --noEmit` on all 4 services |
| test | after lint | Jest with `--passWithNoTests`, uploads coverage artifact |
| build | `main` only | Multi-stage Docker build, push to GHCR with SHA + `latest` tags |
| validate-k8s | always | `kubeconform --strict` on all manifests |
| validate-terraform | always | `terraform validate` |

Images are only pushed on `main`, so PRs only lint and test — cheaper and faster.

**Red run example:** a type error in `api-gateway/src/server.ts` will fail the lint job and block build.

---

## Chaos Monkey demonstration

1. Ensure at least 2 `archive-worker` pods are running:
   ```bash
   kubectl get pods -n absolvid -l app=archive-worker
   ```
2. Start an archive job from the UI.
3. Click **💀 Kill Pod** while the job is running.
4. Watch:
   - The killed pod disappears from the pod list in the UI.
   - Kubernetes schedules a replacement within ~10 s.
   - The surviving replica re-takes the Kafka message (consumer group rebalance).
   - The job completes on the surviving pod.
5. `PodDisruptionBudget` (`k8s/10-pdb.yaml`) guarantees `minAvailable: 1` during node drains.

**Gap timing:** in testing, the pod was replaced in 8–15 seconds. No request was dropped because the api-gateway still served the SSE stream from its own replica.

---

## Single points of failure (honest limitations)

| Component | Why it's a SPOF | Mitigation in scope |
|-----------|----------------|---------------------|
| Kafka (single broker) | If it restarts, in-flight messages may be lost | In production: use Strimzi operator with 3 brokers + replication |
| PostgreSQL (single node) | No read replica, no automatic failover | In production: Patroni or managed RDS |
| `segments-pvc` with `ReadWriteMany` | kind's default StorageClass doesn't support RWX; demo uses emptyDir hack | In production: NFS or CephFS |
| stream-simulator (1 replica) | Only one camera source; if it crashes, no new segments | Low business impact — archive still works on existing segments |

---

## Cost estimate (cloud equivalent, monthly)

If this ran on AWS 24/7:

| Resource | Type | Cost/mo |
|----------|------|---------|
| EKS cluster | t3.medium × 2 worker nodes | ~$140 |
| RDS PostgreSQL | db.t3.micro Multi-AZ | ~$30 |
| MSK Kafka | kafka.t3.small single-AZ | ~$45 |
| ALB load balancer | — | ~$18 |
| EBS storage (PVCs) | gp3 10 GB | ~$1 |
| **Total** | | **~$234/mo** |

**First cut to make:** replace MSK with a single-broker Kafka on the same EC2 node — saves ~$45/mo and is acceptable for a low-traffic system. Second cut: use `t3.small` nodes and reduce to 1 replica during off-hours.

---

## Image sizes

| Image | Base | Final size |
|-------|------|-----------|
| stream-simulator | node:20-alpine + ffmpeg | ~125 MB |
| archive-worker | node:20-alpine + ffmpeg | ~125 MB |
| api-gateway | node:20-alpine | ~82 MB |
| frontend | nginx:1.27-alpine | ~24 MB |

Multi-stage builds keep `devDependencies` and TypeScript compiler out of the final image.

---

## Repository layout

```
sdt-316-final/
├── services/
│   ├── stream-simulator/   # generates .ts segments, Kafka producer
│   ├── archive-worker/     # Kafka consumer, ffmpeg, PostgreSQL
│   ├── api-gateway/        # REST API, SSE, chaos endpoint
│   └── frontend/           # React + Vite demo UI
├── k8s/                    # Kubernetes manifests (numbered, apply in order)
├── terraform/              # IaC: kind cluster + K8s resources
├── .github/workflows/      # CI/CD pipeline
├── docs/                   # product definition, runbook, architecture
└── docker-compose.yml      # local dev stack
```
