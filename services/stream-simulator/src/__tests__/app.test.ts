import request from 'supertest';
import { createApp, CAMERAS, buildSegmentFilename } from '../app';

// ── createApp / HTTP routes ────────────────────────────────────────────────

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const app = createApp({ kafkaReady: false });
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'stream-simulator' });
  });
});

describe('GET /ready', () => {
  it('returns 503 when kafka is not ready', async () => {
    const app = createApp({ kafkaReady: false });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.reason).toMatch(/kafka/i);
  });

  it('returns 200 when kafka is ready', async () => {
    const app = createApp({ kafkaReady: true });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });
});

describe('GET /cameras', () => {
  it('returns exactly 3 cameras', async () => {
    const app = createApp({ kafkaReady: false });
    const res = await request(app).get('/cameras');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
  });

  it('each camera has id, color and label', async () => {
    const app = createApp({ kafkaReady: false });
    const res = await request(app).get('/cameras');
    for (const cam of res.body) {
      expect(cam).toHaveProperty('id');
      expect(cam).toHaveProperty('color');
      expect(cam).toHaveProperty('label');
    }
  });

  it('camera ids are cam-1, cam-2, cam-3', async () => {
    const app = createApp({ kafkaReady: false });
    const res = await request(app).get('/cameras');
    const ids = res.body.map((c: { id: string }) => c.id);
    expect(ids).toEqual(['cam-1', 'cam-2', 'cam-3']);
  });
});

// ── CAMERAS constant ───────────────────────────────────────────────────────

describe('CAMERAS constant', () => {
  it('has 3 entries', () => {
    expect(CAMERAS).toHaveLength(3);
  });

  it('no duplicate ids', () => {
    const ids = CAMERAS.map(c => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('each camera has a non-empty label', () => {
    for (const cam of CAMERAS) {
      expect(cam.label.length).toBeGreaterThan(0);
    }
  });
});

// ── buildSegmentFilename ───────────────────────────────────────────────────

describe('buildSegmentFilename', () => {
  it('formats as <cameraId>_<timestamp>.ts', () => {
    const name = buildSegmentFilename('cam-1', 1700000000000);
    expect(name).toBe('cam-1_1700000000000.ts');
  });

  it('uses the provided cameraId', () => {
    expect(buildSegmentFilename('cam-3', 123)).toMatch(/^cam-3_/);
  });

  it('always ends in .ts', () => {
    expect(buildSegmentFilename('cam-2', 999)).toMatch(/\.ts$/);
  });

  it('timestamp appears in the filename', () => {
    const ts = Date.now();
    expect(buildSegmentFilename('cam-1', ts)).toContain(String(ts));
  });
});
