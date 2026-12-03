import express, { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { Producer } from 'kafkajs';
import * as k8s from '@kubernetes/client-node';

export const CAMERAS = [
  { id: 'cam-1', label: 'Entrance',    color: '#e5484d' },
  { id: 'cam-2', label: 'Parking',     color: '#30a46c' },
  { id: 'cam-3', label: 'Server Room', color: '#3e63dd' },
];

const CAMERA_IDS = new Set(CAMERAS.map(c => c.id));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Never leak driver/SQL error text to clients; log it instead.
function serverError(res: Response, err: unknown) {
  console.error('[api] request failed:', (err as Error).message);
  res.status(500).json({ error: 'Internal error' });
}

export type AppDeps = {
  db:       Pool;
  getProducer: () => Producer | null;
  getK8sApi:   () => k8s.CoreV1Api | null;
  broadcast:   (data: string) => void;
  isDbReady:   () => boolean;
  onSseClient?: (req: Request, res: Response) => void;
};

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  // ── health ────────────────────────────────────────────────────────────────
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'api-gateway' });
  });

  app.get('/ready', (_req, res) => {
    if (!deps.isDbReady()) {
      res.status(503).json({ status: 'not ready', reason: 'db not connected' });
      return;
    }
    res.json({ status: 'ready' });
  });

  // ── streams ───────────────────────────────────────────────────────────────
  app.get('/api/streams', (_req, res) => {
    res.json(CAMERAS);
  });

  // ── archive ───────────────────────────────────────────────────────────────
  app.post('/api/archive', async (req: Request, res: Response) => {
    const { cameraId } = req.body as { cameraId?: string };
    if (!cameraId) { res.status(400).json({ error: 'cameraId required' }); return; }
    // the worker builds file paths from cameraId, so only known cameras are accepted
    if (!CAMERA_IDS.has(cameraId)) { res.status(400).json({ error: 'Unknown camera' }); return; }

    const producer = deps.getProducer();
    if (!producer) { res.status(503).json({ error: 'Kafka not ready' }); return; }

    const jobId  = randomUUID();
    const payload = { jobId, cameraId, requestedAt: Date.now() };

    try {
      await producer.send({
        topic: process.env.KAFKA_REQUESTS_TOPIC ?? 'archive-requests',
        messages: [{ key: jobId, value: JSON.stringify(payload) }],
      });
    } catch (err) {
      console.error('[api] kafka send failed:', (err as Error).message);
      res.status(503).json({ error: 'Kafka unavailable, try again' });
      return;
    }

    try {
      await deps.db.query(
        `INSERT INTO archive_jobs (id, camera_id, status) VALUES ($1, $2, 'PENDING') ON CONFLICT DO NOTHING`,
        [jobId, cameraId],
      );
    } catch (err) {
      // the worker upserts the row anyway; this insert only makes the job visible earlier
      console.error('[api] could not record pending job:', (err as Error).message);
    }

    deps.broadcast(JSON.stringify({
      type: 'JobUpdate', jobId, cameraId, status: 'PENDING',
      step: 'Queued in Kafka', workerPod: 'api-gateway', timestamp: Date.now(),
    }));

    res.json({ jobId, cameraId, status: 'PENDING' });
  });

  // ── jobs ──────────────────────────────────────────────────────────────────
  app.get('/api/jobs', async (_req, res) => {
    try {
      const result = await deps.db.query(`SELECT * FROM archive_jobs ORDER BY created_at DESC LIMIT 50`);
      res.json(result.rows);
    } catch (err) {
      serverError(res, err);
    }
  });

  app.get('/api/jobs/:id', async (req: Request, res: Response) => {
    if (!UUID.test(req.params.id)) { res.status(404).json({ error: 'Not found' }); return; }
    try {
      const result = await deps.db.query('SELECT * FROM archive_jobs WHERE id = $1', [req.params.id]);
      if (result.rows.length === 0) { res.status(404).json({ error: 'Not found' }); return; }
      res.json(result.rows[0]);
    } catch (err) {
      serverError(res, err);
    }
  });

  // ── archived videos ───────────────────────────────────────────────────────
  app.get('/api/archived', async (_req, res) => {
    try {
      const result = await deps.db.query(
        `SELECT av.*, aj.worker_pod FROM archived_videos av
         LEFT JOIN archive_jobs aj ON av.job_id = aj.id
         ORDER BY av.created_at DESC LIMIT 100`,
      );
      res.json(result.rows);
    } catch (err) {
      serverError(res, err);
    }
  });

  // ── SSE ───────────────────────────────────────────────────────────────────
  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type',  'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection',    'keep-alive');
    res.flushHeaders();
    res.write('data: {"type":"connected"}\n\n');
    deps.onSseClient?.(req, res);
  });

  // ── pods ──────────────────────────────────────────────────────────────────
  app.get('/api/pods', async (_req, res) => {
    const k8sApi = deps.getK8sApi();
    if (!k8sApi) { res.json({ pods: [], k8sAvailable: false }); return; }
    try {
      const ns = process.env.K8S_NAMESPACE ?? 'absolvid';
      const result = await k8sApi.listNamespacedPod(ns, undefined, undefined, undefined, undefined, 'app=archive-worker');
      const pods = (result.body as { items: k8s.V1Pod[] }).items.map((p: k8s.V1Pod) => ({
        name:  p.metadata?.name,
        phase: p.status?.phase,
        ready: p.status?.conditions?.find((c: k8s.V1NodeCondition) => c.type === 'Ready')?.status === 'True',
        terminating: Boolean(p.metadata?.deletionTimestamp),
        restarts: p.status?.containerStatuses?.reduce((n, c) => n + c.restartCount, 0) ?? 0,
        node:  p.spec?.nodeName,
        startTime: p.status?.startTime,
      }));
      pods.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      res.json({ pods, k8sAvailable: true });
    } catch (err) {
      serverError(res, err);
    }
  });

  // ── chaos monkey ─────────────────────────────────────────────────────────
  app.post('/api/chaos/kill-pod', async (_req, res) => {
    const k8sApi = deps.getK8sApi();
    if (!k8sApi) { res.status(503).json({ error: 'Kubernetes API not available' }); return; }
    try {
      const ns = process.env.K8S_NAMESPACE ?? 'absolvid';
      const result = await k8sApi.listNamespacedPod(ns, undefined, undefined, undefined, undefined, 'app=archive-worker');
      const running = (result.body as { items: k8s.V1Pod[] }).items.filter((p: k8s.V1Pod) => p.status?.phase === 'Running');
      if (running.length === 0) { res.status(404).json({ error: 'No running archive-worker pods' }); return; }

      const target  = running[Math.floor(Math.random() * running.length)];
      const podName = target.metadata!.name!;

      await k8sApi.deleteNamespacedPod(podName, ns);

      deps.broadcast(JSON.stringify({
        type: 'ChaosEvent', event: 'pod-killed', podName,
        timestamp: Date.now(),
        message: `Chaos Monkey killed pod ${podName} — Kubernetes will restart it`,
      }));

      res.json({ killed: podName, message: `Pod ${podName} deleted — Kubernetes will restart it` });
    } catch (err) {
      serverError(res, err);
    }
  });

  return app;
}
