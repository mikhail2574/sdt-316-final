import request from 'supertest';
import { createApp, pickRecentSegments } from '../app';

describe('pickRecentSegments', () => {
  const files = [
    'cam-1_1796250010.ts', 'cam-1_1796250002.ts', 'cam-1_1796250006.ts',
    'cam-1_1796250014.ts.tmp', 'cam-1.m3u8', 'cam-10_1796250020.ts', 'cam-2_1796250004.ts',
  ];

  it('returns the newest segments of the camera, oldest first', () => {
    expect(pickRecentSegments(files, 'cam-1', 2)).toEqual(['cam-1_1796250006.ts', 'cam-1_1796250010.ts']);
  });

  it('skips segments still being written, playlists and other cameras (cam-10 is not cam-1)', () => {
    expect(pickRecentSegments(files, 'cam-1', 10)).toEqual(
      ['cam-1_1796250002.ts', 'cam-1_1796250006.ts', 'cam-1_1796250010.ts']);
  });

  it('returns an empty list when the camera has no footage', () => {
    expect(pickRecentSegments(files, 'cam-3', 15)).toEqual([]);
  });
});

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
