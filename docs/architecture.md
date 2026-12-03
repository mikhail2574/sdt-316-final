# Architecture — AbsolvID

![Architecture diagram](architecture.png)

Editable source: [`architecture.drawio`](architecture.drawio) (draw.io / diagrams.net).

## Components

| Component | Replicas | Role |
|-----------|----------|------|
| stream-simulator | 1 | One ffmpeg per camera writes continuous HLS: `cam-N.m3u8` + 4 s `cam-N_<epoch>.ts` segments, ~3 min kept. Loops `sources/cam-N.mp4` if present, else a generated test feed. |
| frontend (nginx) | 2 | Serves the React UI, proxies `/api` to api-gateway, serves `/media/live` (segments) and `/media/archive` (clips) read-only. NodePort 30080 → `localhost:8080`. |
| api-gateway | 2 | REST + SSE. Queues archive requests in Kafka, relays `job-updates` to browsers (one consumer group per replica), lists and deletes worker pods (chaos). Internal Service only. |
| archive-worker | 2 | Kafka consumer group `archive-workers`. Copies the last 60 s of segments, joins them with `ffmpeg -c copy`, saves the `.mp4`, records it in PostgreSQL, reports each step. |
| Kafka | 1 | KRaft, no ZooKeeper. Topics `archive-requests`, `job-updates` (2 partitions each). |
| PostgreSQL | 1 | `archive_jobs`, `archived_videos`. |

## Storage

| Volume | Mode | Written by | Read by |
|--------|------|-----------|---------|
| `segments-pvc` (2 Gi) | RWX | stream-simulator | archive-worker, nginx |
| `archive-pvc` (5 Gi) | RWX | archive-worker | nginx |
| `postgres-pvc` (2 Gi) | RWO | PostgreSQL | — |

kind's provisioner has no RWX, so the two shared volumes are static hostPath PVs on one host folder that `kind-config.yaml` mounts into both worker nodes.

## Archive request

```
1. Browser       POST /api/archive {cameraId}         → api-gateway (rejects unknown cameras)
2. api-gateway   publish archive-requests              → Kafka
3. worker A|B    consume (partition owner)             → copy last 15 segments to /tmp
4. worker        ffmpeg concat → .mp4, ffprobe duration → archive-pvc
5. worker        INSERT archived_videos, UPDATE archive_jobs
6. worker        publish job-updates for every step     → Kafka → api-gateway → SSE → Browser
7. Browser       plays /media/archive/<cam>/<job>.mp4   ← nginx
```

## Failover (chaos monkey)

```
POST /api/chaos/kill-pod → api-gateway deletes a random archive-worker pod
  → pod gets SIGTERM, finishes its in-flight job, leaves the consumer group
  → surviving replica takes over all partitions
  → Kubernetes starts a replacement on the free node (topology spread, one per node)
  → no job is lost: the offset is committed only after a job finishes
```

Measured: requests kept completing with at most 2.3 s delay (`docs/write-up.md` §5).
