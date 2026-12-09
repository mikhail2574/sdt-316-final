# AbsolvID — Video Archive Platform

> **SDT-316 Final Project — Infrastructure & DevOps.** Application logic adapted from *AbsolutVideoService* (personal GitLab, Video Systems course). All DevOps work (Dockerfiles, pipeline, Terraform, Kubernetes manifests) is new, written for this course.

Three cameras stream live. An operator clicks **Archive clip**, and the last minute of that camera's real recording is cut into an `.mp4`, indexed in PostgreSQL and becomes playable in the browser. Archive work runs on two Kafka-fed worker replicas on separate nodes, so killing one (**Simulate a pod failure**) does not stop archiving.

![Architecture](docs/architecture.png)

## Quick start

Needs Docker Desktop (running, ≥ 6 GB memory), kind, kubectl and Terraform ≥ 1.6. Port 8080 must be free.

```powershell
./scripts/start.ps1                     # cluster + images + workloads, opens http://localhost:8080 (~5 min first time)
./scripts/start.ps1 -Service frontend   # rebuild and redeploy one service after a change
./scripts/start.ps1 -FrontendDev        # UI with hot reload on http://localhost:5173 against the running cluster
./scripts/stop.ps1                      # delete workloads, volumes and the cluster
```

**Without Kubernetes:** `cp .env.example .env`, set `POSTGRES_PASSWORD`, then `docker compose up --build -d --wait` brings the same six containers up on http://localhost:8080 (one archive-worker; failover is a Kubernetes feature). `docker compose down` stops it, `down -v` also deletes the data.

| Tool | Install (Windows) |
|------|---------|
| Docker Desktop | https://docs.docker.com/desktop/ |
| kind | `winget install Kubernetes.kind` |
| kubectl | `winget install Kubernetes.kubectl` |
| Terraform | `winget install Hashicorp.Terraform` |

**Camera footage:** each camera loops 60 s of real public-domain CCTV footage (entrance, parking lot, store) from `services/stream-simulator/sources/` (sources and authors listed there), with the camera name and a live clock overlaid. Replace a file and run `./scripts/start.ps1 -Service stream-simulator` to change it; a camera without a file falls back to a generated test feed.

## How data flows

```
stream-simulator ── ffmpeg, one process per camera ──► segments volume
                    cam-N.m3u8 (live playlist) + cam-N_<epoch>.ts (4 s, ~3 min kept)

Browser ◄── nginx /media/live/  ◄── segments volume                (live view, hls.js)

Browser ── POST /api/archive ──► api-gateway ──► Kafka archive-requests
                                                     │
                     archive-worker (×2, one per node) ◄┘
                       copy last 60 s of segments → ffmpeg concat → .mp4
                       → archive volume + PostgreSQL (archive_jobs, archived_videos)
                       → Kafka job-updates ──► api-gateway ──SSE──► Browser (progress)

Browser ◄── nginx /media/archive/ ◄── archive volume              (play / download)
```

Terraform owns the cluster and everything stateful (namespace, ConfigMap, Secret, volumes); `k8s/` holds only the workloads. Manual steps without the script are in [`docs/runbook.md`](docs/runbook.md).

## Resilience and security

| | |
|---|---|
| Worker failover | 2 replicas, one per node, PDB `minAvailable: 1`; SIGTERM leaves the Kafka group at once; offsets commit only after a finished job, so interrupted jobs are redone |
| Startup | HTTP probes answer immediately; `/ready` gates traffic until DB/Kafka are connected; Kafka topics are created on start |
| Access | only `api-gateway` has a Kubernetes token (list/delete pods in its namespace); API is internal, reachable only through nginx |
| Input / output | unknown cameras rejected (camera id becomes a file path); DB errors are logged, not returned; CSP and security headers in nginx |
| Containers | non-root users, resource limits, liveness/readiness probes |

## CI/CD

`.github/workflows/ci.yml`, on every push and pull request:

| Job | What it does |
|-----|-------------|
| Lint | `tsc --noEmit` in all 4 services |
| Test | Jest / Vitest in all 4 services |
| Validate | `kubeconform -strict` on `k8s/`, `terraform validate` |
| Build | multi-stage Docker builds pushed to GHCR (`main` only) |

## Repository layout

```
services/stream-simulator   live camera feeds (ffmpeg → HLS)
services/archive-worker     Kafka consumer: segments → .mp4 → PostgreSQL
services/api-gateway        REST API, SSE, pod list and chaos endpoint
services/frontend           React UI + nginx (static files, /api proxy, /media)
k8s/                        workloads: Kafka, Postgres, 4 services, PDBs
terraform/                  kind cluster, namespace, config, secret, volumes
scripts/                    start.ps1 / stop.ps1
docs/                       product definition, write-up, runbook, architecture
evidence/                   captured terraform, failover and end-to-end output
```
