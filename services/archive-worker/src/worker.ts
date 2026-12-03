import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { Kafka, Consumer, Producer } from 'kafkajs';
import { pool, initDb, upsertJob, insertArchivedVideo } from './db';
import { createApp, pickRecentSegments } from './app';

const PORT             = Number(process.env.PORT ?? 3002);
const WORK_DIR         = process.env.WORK_DIR ?? '/tmp/archive-work';
const SEGMENTS_PATH    = process.env.LOCAL_SEGMENTS_PATH ?? '/data/segments';
const ARCHIVE_PATH     = process.env.LOCAL_ARCHIVE_PATH ?? '/data/archive';
const SEGMENT_SECONDS  = Number(process.env.SEGMENT_DURATION_S ?? 4);
const ARCHIVE_WINDOW_S = Number(process.env.ARCHIVE_WINDOW_S ?? 60);
const REQUESTS_TOPIC   = process.env.KAFKA_REQUESTS_TOPIC ?? 'archive-requests';
const UPDATES_TOPIC    = process.env.KAFKA_UPDATES_TOPIC ?? 'job-updates';
const WORKER_POD       = process.env.HOSTNAME ?? os.hostname();

const state = { kafkaReady: false, dbReady: false, workerPod: WORKER_POD };
const app = createApp(state);
let producer: Producer | null = null;
let consumer: Consumer | null = null;

// ── kafka ──────────────────────────────────────────────────────────────────
async function initKafka() {
  const brokers = (process.env.KAFKA_BROKERS ?? 'kafka:9092').split(',');
  const kafka = new Kafka({ clientId: `archive-worker-${WORKER_POD}`, brokers });
  // Short session/rebalance timeouts bound how long a dead replica can hold its partitions
  // (kafkajs defaults: 30 s session, 60 s rebalance).
  consumer = kafka.consumer({
    groupId: process.env.KAFKA_GROUP_ID ?? 'archive-workers',
    sessionTimeout:    10_000,
    rebalanceTimeout:  10_000,
    heartbeatInterval:  1_000,
  });
  producer = kafka.producer();

  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await consumer.connect();
      await producer.connect();
      // subscribing to a topic that does not exist yet fails, so create both up front (no-op if present)
      const admin = kafka.admin();
      await admin.connect();
      await admin.createTopics({ topics: [REQUESTS_TOPIC, UPDATES_TOPIC].map(topic => ({ topic, numPartitions: 2 })) });
      await admin.disconnect();
      state.kafkaReady = true;
      console.log('[kafka] connected');
      return;
    } catch (err) {
      console.error(`[kafka] attempt ${attempt}/20:`, (err as Error).message);
      await sleep(5000);
    }
  }
  throw new Error('Kafka connection failed after 20 attempts');
}

async function subscribeKafka() {
  await consumer!.subscribe({ topic: REQUESTS_TOPIC, fromBeginning: false });
  await consumer!.run({
    // the offset is committed only after this resolves, so a job interrupted by a crash is re-delivered
    eachMessage: async ({ message }) => {
      const raw = message.value?.toString();
      if (!raw) return;
      try {
        await processArchiveRequest(JSON.parse(raw) as ArchiveRequest);
      } catch (err) {
        console.error('[worker] failed to process message:', (err as Error).message);
      }
    },
  });
}

// ── types ─────────────────────────────────────────────────────────────────
interface ArchiveRequest { jobId: string; cameraId: string; requestedAt: number; }

interface JobUpdate {
  type: 'JobUpdate';
  jobId: string;
  cameraId: string;
  status: string;
  step?: string;
  workerPod: string;
  timestamp: number;
  error?: string;
  mp4Key?: string;
  fileSizeBytes?: number;
  durationSeconds?: number;
}

async function publishUpdate(update: Omit<JobUpdate, 'type' | 'workerPod' | 'timestamp'>) {
  await producer?.send({
    topic: UPDATES_TOPIC,
    messages: [{ key: update.jobId, value: JSON.stringify({ type: 'JobUpdate', workerPod: WORKER_POD, timestamp: Date.now(), ...update }) }],
  });
}

async function setStatus(jobId: string, cameraId: string, status: string, step: string) {
  console.log(`[worker] job ${jobId} → ${status}: ${step}`);
  // camera_id is NOT NULL and Postgres checks it before ON CONFLICT, so every upsert must carry it
  await upsertJob(jobId, { status, cameraId, workerPod: WORKER_POD });
  await publishUpdate({ jobId, cameraId, status, step });
}

// ── core pipeline ─────────────────────────────────────────────────────────
async function processArchiveRequest({ jobId, cameraId }: ArchiveRequest) {
  const workDir = path.join(WORK_DIR, jobId);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    await setStatus(jobId, cameraId, 'PROCESSING', 'Job picked up by worker');

    await setStatus(jobId, cameraId, 'LISTING', `Finding the last ${ARCHIVE_WINDOW_S} s of footage`);
    const segments = listRecentSegments(cameraId);
    if (segments.length === 0) throw new Error('No footage recorded for this camera yet');
    await upsertJob(jobId, { cameraId, segmentCount: segments.length, tsFiles: segments });

    // copy first: the live recorder deletes old segments while we work
    await setStatus(jobId, cameraId, 'DOWNLOADING', `Copying ${segments.length} segment(s)`);
    const local = segments.map(src => {
      const dest = path.join(workDir, path.basename(src));
      fs.copyFileSync(src, dest);
      return dest;
    });

    await setStatus(jobId, cameraId, 'CONVERTING', 'Joining segments into one .mp4');
    const mp4Path = await concatToMp4(local, workDir, jobId);
    const sizeBytes = fs.statSync(mp4Path).size;
    const durationSeconds = Math.round(await probeDuration(mp4Path));

    await setStatus(jobId, cameraId, 'UPLOADING', 'Saving video to the archive volume');
    const mp4Key = `archive/${cameraId}/${jobId}.mp4`;
    const destDir = path.join(ARCHIVE_PATH, cameraId);
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(mp4Path, path.join(destDir, `${jobId}.mp4`));

    await setStatus(jobId, cameraId, 'STORING', 'Writing metadata to PostgreSQL');
    await insertArchivedVideo({ jobId, cameraId, mp4Key, fileSizeBytes: sizeBytes, durationSeconds });
    await upsertJob(jobId, { status: 'COMPLETED', cameraId, mp4Key, fileSizeBytes: sizeBytes, durationSeconds });
    await publishUpdate({ jobId, cameraId, status: 'COMPLETED', step: 'Archive complete', mp4Key, fileSizeBytes: sizeBytes, durationSeconds });
    console.log(`[worker] job ${jobId} COMPLETED (${durationSeconds} s, ${sizeBytes} bytes)`);
  } catch (err) {
    const msg = (err as Error).message;
    console.error(`[worker] job ${jobId} FAILED:`, msg);
    await upsertJob(jobId, { status: 'FAILED', cameraId, errorMessage: msg });
    await publishUpdate({ jobId, cameraId, status: 'FAILED', step: 'Job failed', error: msg });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function listRecentSegments(cameraId: string): string[] {
  const count = Math.max(1, Math.ceil(ARCHIVE_WINDOW_S / SEGMENT_SECONDS));
  return pickRecentSegments(fs.readdirSync(SEGMENTS_PATH), cameraId, count)
    .map(f => path.join(SEGMENTS_PATH, f));
}

async function concatToMp4(files: string[], workDir: string, jobId: string): Promise<string> {
  const listFile = path.join(workDir, 'files.txt');
  const mp4Path  = path.join(workDir, `${jobId}.mp4`);
  fs.writeFileSync(listFile, files.map(f => `file '${f}'`).join('\n'));
  await run(process.env.FFMPEG_CMD ?? 'ffmpeg',
    ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', mp4Path]);
  return mp4Path;
}

async function probeDuration(file: string): Promise<number> {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(out.trim()) || 0;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    proc.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    proc.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-300)}`)));
    proc.on('error', reject);
  });
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// ── graceful shutdown ─────────────────────────────────────────────────────
// Node as PID 1 ignores SIGTERM by default: the pod would linger for the full grace
// period and then vanish without leaving the consumer group, so Kafka would hold its
// partitions for another session timeout. disconnect() lets the in-flight job finish,
// commits its offset and leaves the group, so the surviving replica takes over at once.
process.on('SIGTERM', async () => {
  console.log('[worker] SIGTERM: leaving consumer group');
  try {
    await consumer?.disconnect();
    await producer?.disconnect();
  } finally {
    process.exit(0);
  }
});

// ── startup ───────────────────────────────────────────────────────────────
// Listen first so the liveness probe passes while DB and Kafka are still connecting;
// /ready keeps the pod out of the Service until both are up.
app.listen(PORT, () => console.log(`[http] archive-worker listening on :${PORT} (pod: ${WORKER_POD})`));

(async () => {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await pool.query('SELECT 1');
      await initDb();
      state.dbReady = true;
      console.log('[db] connected');
      break;
    } catch (err) {
      console.error(`[db] attempt ${attempt}/20:`, (err as Error).message);
      await sleep(5000);
    }
  }
  await initKafka();
  await subscribeKafka();
})().catch(err => {
  console.error('[startup] fatal:', (err as Error).message);
  process.exit(1);
});
