# Write-up — AbsolvID Video Archive Platform

**Course:** SDT-316 Infrastructure & DevOps · **Student:** Mykhailo Naumenko · **Track:** local (kind)
**Repository:** https://github.com/mikhail2574/sdt-316-final

> Sections marked **[TO CAPTURE]** need real output from the running system. Run the command shown and paste the output (or a screenshot from `evidence/`) in place of the marker.

---

## 1. CI/CD pipeline

Workflow: `.github/workflows/ci.yml`, runs on every push to `main` / `feat/**` and on pull requests to `main`.

| Stage | Jobs | Gate |
|-------|------|------|
| Lint | `tsc --noEmit` for 4 services | — |
| Test | Jest (3 services) | needs Lint |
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

**Cause:** `eslint@^9` in devDependencies conflicts with `@typescript-eslint/*@7`, which only supports eslint 8.
**Fix:** upgrade `@typescript-eslint/eslint-plugin` and `@typescript-eslint/parser` to `^8` (they support eslint 9).
The pipeline works as intended: a broken dependency tree blocks every later stage, so no image is built or pushed.

Fixing the install exposed three more problems that the failed install had hidden:

| Problem | Would fail | Fix |
|---------|-----------|-----|
| `.gitignore` had `*.ts` (meant for MPEG-TS video segments), so no TypeScript source was in the repository | Lint, Test, Build | Keep `*.ts` ignored, but un-ignore `services/*/src/**` |
| `stream-simulator`: `typeof CAMERAS[0]` narrowed the type to `cam-1` only (TS2345) | Lint | `typeof CAMERAS[number]` |
| Terraform destroy provisioner referenced `var.cluster_name`, which is not allowed at destroy time | Validate Terraform, `terraform destroy` | Store the name in `triggers` and use `self.triggers.cluster_name` |

Locally after the fixes: `npm ci`, `tsc --noEmit` and all 76 tests pass in all four services, and `terraform validate` passes.

### Green run

**[TO CAPTURE]** Link to the first passing run after the fix, plus a screenshot of all jobs green.

---

## 2. Terraform — `No changes` plan

Run after `terraform apply`:

```
cd terraform && terraform plan
```

**[TO CAPTURE]** Expected last line: `No changes. Your infrastructure matches the configuration.`

---

## 3. Terraform — `destroy`

```
cd terraform && terraform destroy -auto-approve
```

**[TO CAPTURE]** Expected: 8 resources destroyed (kind cluster, kubeconfig export, namespace, ConfigMap, Secret, 3 PVCs).

---

## 4. Failover demonstration

**Setup:** 2 `archive-worker` replicas, one per node (`topologySpreadConstraints` on `kubernetes.io/hostname`, `DoNotSchedule`): `worker` in zone-a and `worker2` in zone-b, with `PodDisruptionBudget minAvailable: 1`. Both replicas are in Kafka consumer group `archive-workers`. The offset is committed only after a job finishes.

**Procedure:**

1. `kubectl get pods -n absolvid -l app=archive-worker -o wide -w` in a second terminal.
2. Start an archive job in the UI (`POST /api/archive`).
3. While the job is running, press **Kill Pod** in the UI (`POST /api/chaos/kill-pod`).
4. Note the times below from the `-w` output and the UI event log.

| Event | Time |
|-------|------|
| Pod deleted | **[TO CAPTURE]** |
| Job picked up by surviving pod (consumer rebalance) | **[TO CAPTURE]** |
| Replacement pod `Running` | **[TO CAPTURE]** |
| Job `COMPLETED` | **[TO CAPTURE]** |

**Expected result:** the job finishes on the surviving pod, with no lost request. Kubernetes restores the replica count by itself.

---

## 5. Single points of failure

| Component | Failure impact | Production fix |
|-----------|---------------|----------------|
| Kafka (1 broker, KRaft) | No new jobs or status updates until restart. Unreplicated data may be lost. | 3 brokers, replication factor 3 (Strimzi or MSK) |
| PostgreSQL (1 pod) | Job history and video metadata are unavailable until restart. Data survives on the PVC. | Managed DB with standby (RDS Multi-AZ) or Patroni |
| stream-simulator (1 replica) | No new segments. Existing segments can still be archived. | One ingest pod per camera |
| kind control-plane (1 node) | No scheduling or self-healing while it is down. Running pods keep serving. | Managed Kubernetes with an HA control plane |
| RWX volumes on kind | The `standard` StorageClass is node-local, so true RWX is not available. | NFS / EFS / CephFS |

Not single points of failure: `archive-worker` (2 replicas + PDB + one pod per node), `api-gateway` (2 replicas), `frontend` (2 replicas).

---

## 6. Cost estimate (AWS equivalent, eu-west-1, on-demand, per month)

| Resource | Size | ≈ USD |
|----------|------|-------|
| EKS control plane | 1 cluster | 73 |
| EC2 worker nodes | 2 × t3.medium | 67 |
| RDS PostgreSQL | db.t3.micro, Multi-AZ, 20 GB | 31 |
| Amazon MSK | 2 × kafka.t3.small + storage | 76 |
| Application Load Balancer | 1 | 22 |
| EBS (PVCs) + ECR | 9 GB + 4 images | 2 |
| **Total** | | **≈ 270** |

These are approximate list prices. Check them in the AWS Pricing Calculator before you rely on them.
**First cut:** run Kafka as a single pod in the cluster instead of MSK (−≈ 76). **Second cut:** stop the dev environment outside working hours (−≈ 40 % of EC2 cost).

---

## 7. Tests

| Service | Framework | Tests |
|---------|-----------|-------|
| api-gateway | Jest + supertest | 24 |
| archive-worker | Jest | 14 |
| stream-simulator | Jest + supertest | 13 |
| frontend | Vitest | 25 |
| **Total** | | **76** |

All 76 tests pass locally. Services use dependency injection (`createApp(deps)`), so the HTTP layer is tested without Kafka, PostgreSQL or the Kubernetes API.
