import express, { Request, Response } from 'express';
import cors from 'cors';
import * as path from 'path';
import { Pool } from 'pg';
import { Producer } from 'kafkajs';
import { v4 as uuidv4 } from 'uuid';
import * as k8s from '@kubernetes/client-node';

export const CAMERAS = [
  { id: 'cam-1', label: 'Camera 1 — Entrance',    color: '#e74c3c' },
  { id: 'cam-2', label: 'Camera 2 — Parking',     color: '#2ecc71' },
  { id: 'cam-3', label: 'Camera 3 — Server Room', color: '#3498db' },
];

export type AppDeps = {
  db:       Pool;
  getProducer: () => Producer | null;
  getK8sApi:   () => k8s.CoreV1Api | null;
  broadcast:   (data: string) => void;
  isDbReady:   () => boolean;
  onSseClient?: (req: Request, res: Response) => void;
};

export function createApp(deps: AppDeps, frontendDist = '') {
  const app = express();
  app.use(cors());
  app.use(express.json());

  if (frontendDist) {
    app.use(express.static(frontendDist));
  }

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

    const producer = deps.getProducer();
    if (!producer) { res.status(503).json({ error: 'Kafka not ready' }); return; }

    const jobId  = uuidv4();
    const payload = { jobId, cameraId, requestedAt: Date.now() };

    await producer.send({
      topic: process.env.KAFKA_REQUESTS_TOPIC ?? 'archive-requests',
      messages: [{ key: jobId, value: JSON.stringify(payload) }],
    });

    try {
      await deps.db.query(
        `INSERT INTO archive_jobs (id, camera_id, status) VALUES ($1, $2, 'PENDING') ON CONFLICT DO NOTHING`,
        [jobId, cameraId],
      );
    } catch { /* table might not exist in test */ }

    deps.broadcast(JSON.stringify({
      type: 'JobUpdate', jobId, cameraId, status: 'PENDING',
      step: 'Archive request received — queued in Kafka',
      workerPod: 'api-gateway', timestamp: Date.now(),
    }));

    res.json({ jobId, cameraId, status: 'PENDING' });
  });

  // ── jobs ──────────────────────────────────────────────────────────────────
  app.get('/api/jobs', async (_req, res) => {
    try {
      const result = await deps.db.query(`SELECT * FROM archive_jobs ORDER BY created_at DESC LIMIT 50`);
      res.json(result.rows);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/jobs/:id', async (req: Request, res: Response) => {
    try {
      const result = await deps.db.query('SELECT * FROM archive_jobs WHERE id = $1', [req.params.id]);
      if (result.rows.length === 0) { res.status(404).json({ error: 'Not found' }); return; }
      res.json(result.rows[0]);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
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
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ── SSE ───────────────────────────────────────────────────────────────────
  app.get('/api/events', (req: Request, res: Response) => {
    res.setHeader('Content-Type',  'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection',    'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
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
        node:  p.spec?.nodeName,
        startTime: p.status?.startTime,
      }));
      res.json({ pods, k8sAvailable: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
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
      res.status(500).json({ error: (err as Error).message });
    }
  });

  if (frontendDist) {
    app.get('*', (_req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  return app;
}
