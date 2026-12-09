import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { CAMERAS, Camera, buildFfmpegArgs, createApp, expiredSegments } from './app';

const PORT            = Number(process.env.PORT ?? 3001);
const SEGMENTS_PATH   = process.env.LOCAL_SEGMENTS_PATH ?? '/data/segments';
const SOURCES_PATH    = process.env.SOURCES_PATH ?? '/app/sources';
const SEGMENT_SECONDS = Number(process.env.SEGMENT_DURATION_S ?? 4);
// keep 3 minutes on disk so the archive-worker can always cut the last minute
const RETAIN_SECONDS  = 180;

const procs = new Map<string, ChildProcess>();
let stopping = false;

function sourceFor(camera: Camera): string | undefined {
  const file = path.join(SOURCES_PATH, `${camera.id}.mp4`);
  return fs.existsSync(file) ? file : undefined;
}

// Segments of a previous pod are not tracked by the new ffmpeg's retention, so clear them.
function clearOldSegments(camera: Camera) {
  for (const f of fs.readdirSync(SEGMENTS_PATH)) {
    if (f.startsWith(`${camera.id}_`) || f.startsWith(`${camera.id}.m3u8`)) {
      fs.rmSync(path.join(SEGMENTS_PATH, f), { force: true });
    }
  }
}

function startStream(camera: Camera) {
  const source = sourceFor(camera);
  const args = buildFfmpegArgs(camera, { outDir: SEGMENTS_PATH, segmentSeconds: SEGMENT_SECONDS, source });
  const proc = spawn(process.env.FFMPEG_CMD ?? 'ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  procs.set(camera.id, proc);
  console.log(`[sim] ${camera.id} streaming from ${source ?? 'generated test feed'}`);

  let stderr = '';
  proc.stderr?.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-500); });
  proc.on('exit', (code) => {
    procs.delete(camera.id);
    if (stopping) return;
    console.error(`[sim] ${camera.id} ffmpeg exited (${code}), restarting in 2 s: ${stderr.trim()}`);
    setTimeout(() => startStream(camera), 2000);
  });
}

const app = createApp({ runningStreams: () => procs.size });
app.listen(PORT, () => console.log(`[http] stream-simulator listening on :${PORT}`));

fs.mkdirSync(SEGMENTS_PATH, { recursive: true });
for (const camera of CAMERAS) {
  clearOldSegments(camera);
  startStream(camera);
}

// Retention must never take recording down with it: if the volume is briefly
// unavailable, log and try again on the next tick.
setInterval(() => {
  try {
    const old = expiredSegments(fs.readdirSync(SEGMENTS_PATH), Date.now() / 1000, RETAIN_SECONDS);
    for (const f of old) fs.rmSync(path.join(SEGMENTS_PATH, f), { force: true });
  } catch (err) {
    console.warn('[sim] segment cleanup failed:', (err as Error).message);
  }
}, 10_000);

process.on('SIGTERM', () => {
  stopping = true;
  for (const p of procs.values()) p.kill('SIGTERM');
  setTimeout(() => process.exit(0), 1000);
});
