# Product Definition — AbsolvID Video Archive Platform

**Course:** SDT-316 Infrastructure & DevOps  
**Student:** Mykhailo Naumenko  
**Application origin:** Adapted from *AbsolutVideoService*, personal project, Video Systems course (GitLab)

---

## What is this product?

AbsolvID is a **video surveillance archive service** for small and medium businesses. Security cameras stream continuously. AbsolvID ingests those streams, stores short segments, and lets operators request an archive — a cleaned-up `.mp4` file covering the last N minutes — on demand.

**Who uses it:**
- **Security operators** — trigger an archive when an incident is spotted ("something happened at 14:30, archive Camera 2")
- **Managers** — review archived footage via a simple browser UI
- **IT team** — monitor the pipeline and restart failed workers

---

## Core entities

| Entity | Description |
|--------|-------------|
| **Camera** | A logical video source (cam-1, cam-2, cam-3). In production: an IP camera; in this demo: simulated by ffmpeg. |
| **Segment** | A short `.ts` file (~10 s) produced continuously by the stream-simulator. Stored on a shared volume. |
| **Archive Job** | A request to convert and package recent segments for a camera into one `.mp4`. Has a lifecycle: `PENDING → PROCESSING → CONVERTING → STORING → COMPLETED`. |
| **Archived Video** | The finished `.mp4` file, referenced in PostgreSQL with its path, duration, and size. |
| **Worker Pod** | A Kubernetes pod running the `archive-worker` service. Each job is processed by exactly one pod; the pod ID is recorded so we know which replica did the work. |

---

## What breaks for the business if the service is down for an hour?

1. **Segments are still generated** (stream-simulator is decoupled), but no archives can be requested.
2. **Incident evidence cannot be retrieved.** If a theft or access violation happened in the last hour, the operator cannot pull the footage. This is the core business risk — it may have legal consequences.
3. **Operator trust is damaged.** A surveillance system that cannot produce footage on demand is useless.
4. **Kafka messages back up.** If archive-workers are down and requests keep coming, the `archive-requests` topic grows. When workers come back, they process the backlog — which justifies the persistent consumer-group offset approach used here.

**Justification for HA:** two `archive-worker` replicas + `PodDisruptionBudget` mean one pod can crash or be drained without dropping any work.

---

## The two operations implemented

### 1. Archive a stream

**Actor:** operator (or the demo UI)  
**Trigger:** `POST /api/archive { cameraId }`  
**Flow:**
1. api-gateway publishes to Kafka `archive-requests`
2. archive-worker picks up the message
3. Lists `.ts` segments on the shared PVC for that camera
4. Downloads/copies them to a local temp dir
5. Runs `ffmpeg -f concat` to produce a single `.mp4`
6. Writes the file to the archive PVC
7. Inserts a row into `archived_videos` in PostgreSQL
8. Publishes status updates to `job-updates` → SSE → browser

**Visible in the UI:** the Pipeline Events panel shows each step as it happens, with the pod name that processed it.

### 2. Kill a worker pod (Chaos Monkey)

**Actor:** operator (demo/test)  
**Trigger:** `POST /api/chaos/kill-pod`  
**Flow:**
1. api-gateway calls the Kubernetes API to delete a random `archive-worker` pod
2. If a job was in progress, Kafka's consumer-group rebalances — the surviving replica picks up the uncommitted offset and re-processes the job
3. Kubernetes schedules a replacement pod within ~10–15 s
4. The UI shows the pod list recover in real time

**Purpose:** demonstrates that the system is fault-tolerant and that losing a worker pod does not lose the work.

---

## Deployment track

**Local track** — `kind` cluster with 1 control-plane + 2 worker nodes.  
**Reason:** no cloud account budget for a continuous demo setup; the infrastructure reasoning (replicas, spread constraints, PDB, node draining) is identical to the cloud track.
