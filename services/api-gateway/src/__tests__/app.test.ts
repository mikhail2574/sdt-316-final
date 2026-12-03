import request from 'supertest';
import { Pool } from 'pg';
import { Producer } from 'kafkajs';
import { createApp, CAMERAS, AppDeps } from '../app';

// ── helpers ───────────────────────────────────────────────────────────────

function makeDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  const mockQuery = jest.fn().mockResolvedValue({ rows: [] });
  const fakeDb = { query: mockQuery } as unknown as Pool;

  return {
    db:          fakeDb,
    getProducer: () => null,
    getK8sApi:   () => null,
    broadcast:   jest.fn(),
    isDbReady:   () => true,
    ...overrides,
  };
}

// ── /health ───────────────────────────────────────────────────────────────

describe('GET /health', () => {
  it('returns 200 ok', async () => {
    const app = createApp(makeDeps());
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'api-gateway' });
  });
});

// ── /ready ────────────────────────────────────────────────────────────────

describe('GET /ready', () => {
  it('returns 503 when db is not ready', async () => {
    const app = createApp(makeDeps({ isDbReady: () => false }));
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.reason).toMatch(/db/i);
  });

  it('returns 200 when db is ready', async () => {
    const app = createApp(makeDeps({ isDbReady: () => true }));
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });
});

// ── /api/streams ──────────────────────────────────────────────────────────

describe('GET /api/streams', () => {
  it('returns 3 cameras', async () => {
    const res = await request(createApp(makeDeps())).get('/api/streams');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
  });

  it('each camera has id, label and color', async () => {
    const res = await request(createApp(makeDeps())).get('/api/streams');
    for (const cam of res.body) {
      expect(cam).toHaveProperty('id');
      expect(cam).toHaveProperty('label');
      expect(cam).toHaveProperty('color');
    }
  });

  it('camera ids match CAMERAS constant', async () => {
    const res = await request(createApp(makeDeps())).get('/api/streams');
    const ids = res.body.map((c: { id: string }) => c.id);
    expect(ids).toEqual(CAMERAS.map(c => c.id));
  });
});

// ── /api/archive ──────────────────────────────────────────────────────────

describe('POST /api/archive', () => {
  it('returns 400 when cameraId is missing', async () => {
    const app = createApp(makeDeps());
    const res = await request(app).post('/api/archive').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cameraId/i);
  });

  it('rejects unknown cameras (cameraId becomes a file path in the worker)', async () => {
    const mockSend = jest.fn();
    const app = createApp(makeDeps({ getProducer: () => ({ send: mockSend } as unknown as Producer) }));
    const res = await request(app).post('/api/archive').send({ cameraId: '../../etc' });
    expect(res.status).toBe(400);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('returns 503 without leaking details when kafka send fails', async () => {
    const send = jest.fn().mockRejectedValue(new Error('broker 10.0.0.7 down'));
    const app = createApp(makeDeps({ getProducer: () => ({ send } as unknown as Producer) }));
    const res = await request(app).post('/api/archive').send({ cameraId: 'cam-1' });
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/10\.0\.0\.7/);
  });

  it('returns 503 when kafka producer is null', async () => {
    const app = createApp(makeDeps({ getProducer: () => null }));
    const res = await request(app)
      .post('/api/archive')
      .send({ cameraId: 'cam-1' });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/kafka/i);
  });

  it('publishes to kafka and returns jobId when producer is available', async () => {
    const mockSend = jest.fn().mockResolvedValue(undefined);
    const fakeProducer = { send: mockSend } as unknown as Producer;
    const broadcast    = jest.fn();

    const app = createApp(makeDeps({
      getProducer: () => fakeProducer,
      broadcast,
    }));

    const res = await request(app)
      .post('/api/archive')
      .send({ cameraId: 'cam-2' });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('jobId');
    expect(res.body.cameraId).toBe('cam-2');
    expect(res.body.status).toBe('PENDING');

    // kafka was called
    expect(mockSend).toHaveBeenCalledTimes(1);
    const sentMsg = mockSend.mock.calls[0][0] as { messages: { value: string }[] };
    const payload = JSON.parse(sentMsg.messages[0].value);
    expect(payload.cameraId).toBe('cam-2');
    expect(payload).toHaveProperty('jobId');
  });

  it('broadcasts a PENDING job update via SSE after archiving', async () => {
    const mockSend = jest.fn().mockResolvedValue(undefined);
    const broadcast = jest.fn();

    const app = createApp(makeDeps({
      getProducer: () => ({ send: mockSend } as unknown as Producer),
      broadcast,
    }));

    await request(app).post('/api/archive').send({ cameraId: 'cam-3' });

    expect(broadcast).toHaveBeenCalledTimes(1);
    const broadcasted = JSON.parse(broadcast.mock.calls[0][0]);
    expect(broadcasted.status).toBe('PENDING');
    expect(broadcasted.cameraId).toBe('cam-3');
  });
});

// ── /api/jobs ─────────────────────────────────────────────────────────────

describe('GET /api/jobs', () => {
  it('returns empty array when no jobs', async () => {
    const app = createApp(makeDeps());
    const res = await request(app).get('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns job rows from db', async () => {
    const rows = [{ id: 'abc', camera_id: 'cam-1', status: 'COMPLETED' }];
    const mockQuery = jest.fn().mockResolvedValue({ rows });
    const app = createApp(makeDeps({
      db: { query: mockQuery } as unknown as Pool,
    }));
    const res = await request(app).get('/api/jobs');
    expect(res.body).toEqual(rows);
  });

  it('returns 500 on db error without exposing the driver message', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const mockQuery = jest.fn().mockRejectedValue(new Error('db exploded'));
    const app = createApp(makeDeps({
      db: { query: mockQuery } as unknown as Pool,
    }));
    const res = await request(app).get('/api/jobs');
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Internal error');
  });
});

// ── /api/jobs/:id ─────────────────────────────────────────────────────────

describe('GET /api/jobs/:id', () => {
  const JOB_ID = '1253c21d-292e-4a13-9079-dd64eb5f6f0f';

  it('returns 404 when job not found', async () => {
    const mockQuery = jest.fn().mockResolvedValue({ rows: [] });
    const app = createApp(makeDeps({
      db: { query: mockQuery } as unknown as Pool,
    }));
    const res = await request(app).get(`/api/jobs/${JOB_ID}`);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a malformed id without querying the db', async () => {
    const mockQuery = jest.fn();
    const app = createApp(makeDeps({ db: { query: mockQuery } as unknown as Pool }));
    const res = await request(app).get('/api/jobs/not-a-uuid');
    expect(res.status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('returns job when found', async () => {
    const job = { id: JOB_ID, camera_id: 'cam-1', status: 'COMPLETED' };
    const mockQuery = jest.fn().mockResolvedValue({ rows: [job] });
    const app = createApp(makeDeps({
      db: { query: mockQuery } as unknown as Pool,
    }));
    const res = await request(app).get(`/api/jobs/${JOB_ID}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(job);
  });
});

// ── /api/archived ─────────────────────────────────────────────────────────

describe('GET /api/archived', () => {
  it('returns empty array when no archived videos', async () => {
    const app = createApp(makeDeps());
    const res = await request(app).get('/api/archived');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns archived video rows', async () => {
    const rows = [{ id: 'v1', camera_id: 'cam-1', mp4_key: 'archive/cam-1/j.mp4' }];
    const mockQuery = jest.fn().mockResolvedValue({ rows });
    const app = createApp(makeDeps({
      db: { query: mockQuery } as unknown as Pool,
    }));
    const res = await request(app).get('/api/archived');
    expect(res.body).toEqual(rows);
  });
});

// ── /api/pods ─────────────────────────────────────────────────────────────

describe('GET /api/pods', () => {
  it('returns k8sAvailable false when no k8s client', async () => {
    const app = createApp(makeDeps({ getK8sApi: () => null }));
    const res = await request(app).get('/api/pods');
    expect(res.status).toBe(200);
    expect(res.body.k8sAvailable).toBe(false);
    expect(res.body.pods).toEqual([]);
  });

  it('returns pod list when k8s is available', async () => {
    const fakePods = [
      { metadata: { name: 'archive-worker-abc' }, status: { phase: 'Running', conditions: [] }, spec: { nodeName: 'node-1' } },
    ];
    const mockList = jest.fn().mockResolvedValue({
      body: { items: fakePods },
    });
    const fakeK8s = { listNamespacedPod: mockList } as never;

    const app = createApp(makeDeps({ getK8sApi: () => fakeK8s }));
    const res = await request(app).get('/api/pods');
    expect(res.status).toBe(200);
    expect(res.body.k8sAvailable).toBe(true);
    expect(res.body.pods).toHaveLength(1);
    expect(res.body.pods[0].name).toBe('archive-worker-abc');
  });
});

// ── /api/chaos/kill-pod ───────────────────────────────────────────────────

describe('POST /api/chaos/kill-pod', () => {
  it('returns 503 when k8s not available', async () => {
    const app = createApp(makeDeps({ getK8sApi: () => null }));
    const res = await request(app).post('/api/chaos/kill-pod');
    expect(res.status).toBe(503);
  });

  it('returns 404 when no running pods', async () => {
    const mockList = jest.fn().mockResolvedValue({
      body: { items: [{ metadata: { name: 'p' }, status: { phase: 'Pending' }, spec: {} }] },
    });
    const fakeK8s = { listNamespacedPod: mockList } as never;
    const app = createApp(makeDeps({ getK8sApi: () => fakeK8s }));
    const res = await request(app).post('/api/chaos/kill-pod');
    expect(res.status).toBe(404);
  });

  it('deletes a running pod and returns its name', async () => {
    const mockList = jest.fn().mockResolvedValue({
      body: { items: [{ metadata: { name: 'archive-worker-xyz' }, status: { phase: 'Running' }, spec: {} }] },
    });
    const mockDelete = jest.fn().mockResolvedValue({});
    const broadcast  = jest.fn();
    const fakeK8s = { listNamespacedPod: mockList, deleteNamespacedPod: mockDelete } as never;

    const app = createApp(makeDeps({ getK8sApi: () => fakeK8s, broadcast }));
    const res = await request(app).post('/api/chaos/kill-pod');

    expect(res.status).toBe(200);
    expect(res.body.killed).toBe('archive-worker-xyz');
    expect(mockDelete).toHaveBeenCalledWith('archive-worker-xyz', expect.any(String));

    // SSE broadcast was called with chaos event
    const event = JSON.parse(broadcast.mock.calls[0][0]);
    expect(event.type).toBe('ChaosEvent');
    expect(event.podName).toBe('archive-worker-xyz');
  });
});

// ── CAMERAS constant ──────────────────────────────────────────────────────

describe('CAMERAS constant', () => {
  it('has 3 cameras', () => {
    expect(CAMERAS).toHaveLength(3);
  });

  it('no duplicate ids', () => {
    const ids = CAMERAS.map(c => c.id);
    expect(new Set(ids).size).toBe(3);
  });
});
