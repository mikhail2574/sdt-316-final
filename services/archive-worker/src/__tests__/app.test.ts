import request from 'supertest';
import { createApp } from '../app';

describe('GET /health', () => {
  it('returns 200 with pod name', async () => {
    const app = createApp({ kafkaReady: false, dbReady: false, workerPod: 'test-pod-abc' });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'archive-worker', pod: 'test-pod-abc' });
  });

  it('always returns 200 regardless of readiness', async () => {
    const app = createApp({ kafkaReady: false, dbReady: false, workerPod: 'x' });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });
});

describe('GET /ready', () => {
  it('returns 503 when both kafka and db are not ready', async () => {
    const app = createApp({ kafkaReady: false, dbReady: false, workerPod: 'x' });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.kafka).toBe(false);
    expect(res.body.db).toBe(false);
  });

  it('returns 503 when only kafka is not ready', async () => {
    const app = createApp({ kafkaReady: false, dbReady: true, workerPod: 'x' });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.kafka).toBe(false);
  });

  it('returns 503 when only db is not ready', async () => {
    const app = createApp({ kafkaReady: true, dbReady: false, workerPod: 'x' });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.db).toBe(false);
  });

  it('returns 200 when both kafka and db are ready', async () => {
    const app = createApp({ kafkaReady: true, dbReady: true, workerPod: 'x' });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });
});
