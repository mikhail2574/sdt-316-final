import request from 'supertest';
import { createApp, CAMERAS, buildFfmpegArgs, expiredSegments } from '../app';

const running = (n: number) => createApp({ runningStreams: () => n });

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(running(0)).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', service: 'stream-simulator' });
  });
});

describe('GET /ready', () => {
  it('returns 503 until every camera stream is running', async () => {
    const res = await request(running(CAMERAS.length - 1)).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ running: CAMERAS.length - 1, expected: CAMERAS.length });
  });

  it('returns 200 when all streams are running', async () => {
    const res = await request(running(CAMERAS.length)).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });
});

describe('GET /cameras', () => {
  it('lists cam-1, cam-2, cam-3 with labels', async () => {
    const res = await request(running(0)).get('/cameras');
    expect(res.status).toBe(200);
    expect(res.body.map((c: { id: string }) => c.id)).toEqual(['cam-1', 'cam-2', 'cam-3']);
    for (const cam of res.body) expect(cam.label.length).toBeGreaterThan(0);
  });
});

describe('expiredSegments', () => {
  const now = 1796257200;
  const files = ['cam-1_1796257000.ts', 'cam-1_1796257100.ts', 'cam-2_1796257019.ts',
                 'cam-1.m3u8', 'cam-1_1796257196.ts.tmp', 'notes.txt'];

  it('returns segments older than the retention window', () => {
    expect(expiredSegments(files, now, 180)).toEqual(['cam-1_1796257000.ts', 'cam-2_1796257019.ts']);
  });

  it('never touches playlists, in-progress segments or other files', () => {
    expect(expiredSegments(files, now + 10_000, 180)).not.toEqual(
      expect.arrayContaining(['cam-1.m3u8', 'cam-1_1796257196.ts.tmp', 'notes.txt']));
  });
});

describe('buildFfmpegArgs', () => {
  const opts = { outDir: '/data/segments', segmentSeconds: 4 };
  const args = buildFfmpegArgs(CAMERAS[0], opts);
  const after = (flag: string) => args[args.indexOf(flag) + 1];

  it('writes an HLS playlist named after the camera', () => {
    expect(args[args.length - 1]).toBe('/data/segments/cam-1.m3u8');
    expect(after('-f')).toBe('lavfi');
    expect(args).toContain('hls');
  });

  it('names segments <camera>_<epoch>.ts so they sort chronologically', () => {
    expect(after('-hls_segment_filename')).toBe('/data/segments/cam-1_%s.ts');
    expect(after('-strftime')).toBe('1');
  });

  it('uses the configured segment length with a keyframe at every boundary', () => {
    expect(after('-hls_time')).toBe('4');
    expect(after('-force_key_frames')).toBe('expr:gte(t,n_forced*4)');
  });

  it('writes segments atomically and leaves retention to the simulator', () => {
    expect(after('-hls_flags')).toContain('temp_file');
    expect(after('-hls_flags')).not.toContain('delete_segments');
  });

  it('loops a source video forever when one is provided', () => {
    const withSource = buildFfmpegArgs(CAMERAS[1], { ...opts, source: '/app/sources/cam-2.mp4' });
    expect(withSource).toEqual(expect.arrayContaining(['-stream_loop', '-1', '-i', '/app/sources/cam-2.mp4']));
    expect(withSource).not.toContain('lavfi');
  });

  it('overlays the camera name on the picture', () => {
    expect(after('-vf')).toContain("CAM-1 ENTRANCE");
  });
});
