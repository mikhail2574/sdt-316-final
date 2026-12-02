# Architecture — AbsolvID

![Architecture diagram](architecture.png)

Editable source: [`architecture.drawio`](architecture.drawio) (open in draw.io / diagrams.net).

## Component diagram (text)

```
╔═══════════════════════════════════════════════════════════════╗
║  Kubernetes Namespace: absolvid                               ║
║                                                               ║
║  ┌─────────────┐    ┌─────────────────────────────────────┐  ║
║  │  frontend   │    │          api-gateway                 │  ║
║  │  nginx SPA  │◄───│  Express + SSE + K8s client          │  ║
║  │  ×2 replicas│    │  ×2 replicas                         │  ║
║  └─────────────┘    └────────────┬──────────────┬──────────┘  ║
║       NodePort:30080             │ pub          │ sub          ║
║                                  │              │              ║
║                             ╔════▼══════════════▼════╗        ║
║                             ║        KAFKA           ║        ║
║                             ║  archive-requests      ║        ║
║                             ║  job-updates           ║        ║
║                             ║  stream-segments       ║        ║
║                             ╚════▲══════════════▲════╝        ║
║                                  │ sub          │ pub          ║
║  ┌────────────────────┐    ┌─────▼──────────────┴──────────┐  ║
║  │  stream-simulator  │    │       archive-worker           │  ║
║  │  ffmpeg lavfi      │pub │  .ts → .mp4 via ffmpeg         │  ║
║  │  ×1 replica        ├────►  writes to PVC + PostgreSQL    │  ║
║  └────────────────────┘    │  ×2 replicas                   │  ║
║                             └────────────────────────────────┘  ║
║                                                               ║
║  ┌─────────────┐    ┌────────────┐    ┌────────────────────┐ ║
║  │  PostgreSQL │    │  segments  │    │      archive       │ ║
║  │  metadata   │    │  PVC (RWX) │    │      PVC (RWX)     │ ║
║  │  PVC (RWO)  │    │  .ts files │    │      .mp4 files    │ ║
║  └─────────────┘    └────────────┘    └────────────────────┘ ║
╚═══════════════════════════════════════════════════════════════╝
```

## Data flow — archive request

```
1. Browser  ──POST /api/archive──►  api-gateway
2. api-gateway  ──publish──►  Kafka: archive-requests
3. archive-worker (pod A or B)  ◄──consume──  Kafka
4. archive-worker  ──read──►  segments PVC  (.ts files)
5. archive-worker  ──ffmpeg concat──►  /tmp/work/<jobId>.mp4
6. archive-worker  ──write──►  archive PVC  (.mp4 file)
7. archive-worker  ──INSERT──►  PostgreSQL  (archived_videos)
8. archive-worker  ──publish──►  Kafka: job-updates  (each step)
9. api-gateway  ◄──consume──  Kafka: job-updates
10. api-gateway  ──SSE──►  Browser  (real-time step display)
```

## Kubernetes objects

| Object | Name | Purpose |
|--------|------|---------|
| Namespace | absolvid | isolation |
| ConfigMap | absolvid-config | env vars for all services |
| Secret | absolvid-secrets | Postgres password, MinIO keys |
| PVC | segments-pvc (RWX, 2Gi) | .ts segments shared between simulator and worker |
| PVC | archive-pvc (RWX, 5Gi) | final .mp4 files |
| PVC | postgres-pvc (RWO, 2Gi) | Postgres data directory |
| Deployment | stream-simulator | 1 replica, ffmpeg, Kafka producer |
| Deployment | archive-worker | **2 replicas**, ffmpeg, Kafka consumer, writes DB |
| Deployment | api-gateway | 2 replicas, REST+SSE, K8s API client |
| Deployment | frontend | 2 replicas, nginx |
| Deployment | kafka + zookeeper | message bus |
| Deployment | postgres | metadata store |
| Service (NodePort) | frontend | :30080 |
| Service (NodePort) | api-gateway | :30000 |
| PodDisruptionBudget | archive-worker-pdb | minAvailable: 1 during drains |
| PodDisruptionBudget | api-gateway-pdb | minAvailable: 1 during drains |
| ServiceAccount + Role + RoleBinding | api-gateway-sa | allows listing/deleting pods (chaos monkey) |

## High availability argument

- **archive-worker** has 2 replicas spread across 2 worker nodes via `topologySpreadConstraints`.
- Kafka consumer group `archive-workers` means both replicas share the work.  
  If one pod dies, Kafka rebalances and the surviving pod continues.
- `PodDisruptionBudget` prevents both replicas being drained simultaneously.
- **api-gateway** has 2 replicas; SSE connections are independent per replica (no shared state needed — Kafka fan-out delivers to both).

## Chaos Monkey path

```
POST /api/chaos/kill-pod
  → api-gateway calls k8s CoreV1Api.deleteNamespacedPod(random archive-worker pod)
  → pod deleted → Kafka consumer group rebalances (~5-10 s)
  → K8s scheduler creates replacement pod (~10-15 s)
  → new pod connects to Kafka, Postgres, resumes work
  → no job is lost (Kafka offset not committed until job finishes)
```
