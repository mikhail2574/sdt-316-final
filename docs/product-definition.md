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
| **Segment** | A 4 s `.ts` piece of a camera's continuous live recording (HLS). About 3 minutes are kept on a shared volume; the browser plays the same segments live. |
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
1. api-gateway checks the camera and publishes to Kafka `archive-requests`
2. archive-worker picks up the message
3. Takes the last 60 s of that camera's recorded segments and copies them to a temp dir
4. Joins them with `ffmpeg` into one `.mp4` (no re-encoding) and measures it with `ffprobe`
5. Writes the file to the archive volume
6. Inserts a row into `archived_videos` in PostgreSQL
7. Publishes status updates to `job-updates` → SSE → browser

**Visible in the UI:** progress on the camera tile and in the Activity tab, with the pod that did the work; the clip then appears in the Archive tab for playback and download.

### 2. Kill a worker pod (Chaos Monkey)

**Actor:** operator (demo/test)  
**Trigger:** "Simulate a pod failure" in the UI (`POST /api/chaos/kill-pod`)  
**Flow:**
1. api-gateway calls the Kubernetes API to delete a random `archive-worker` pod
2. The pod finishes its current job, leaves the Kafka consumer group, and the surviving replica takes over all new requests
3. Kubernetes starts a replacement pod at once (Ready after ~23 s in testing)
4. The UI shows the pod stopping, the replacement starting, and archive jobs still completing

**Purpose:** demonstrates that the system is fault-tolerant and that losing a worker pod does not lose the work.

---

## Deployment track

**Local track** — `kind` cluster with 1 control-plane + 2 worker nodes.  
**Reason:** no cloud account budget for a continuous demo setup; the infrastructure reasoning (replicas, spread constraints, PDB, node draining) is identical to the cloud track.
