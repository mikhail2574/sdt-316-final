import dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { spawn } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import { Kafka, Consumer, Producer } from 'kafkajs';
import {
  S3Client, GetObjectCommand, PutObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { pool, initDb, upsertJob, insertArchivedVideo } from './db';
import { createApp } from './app';

dotenv.config();

const PORT        = Number(process.env.PORT ?? 3002);
const WORK_DIR    = process.env.WORK_DIR ?? '/tmp/archive-work';
const STORAGE_TYPE = process.env.STORAGE_TYPE ?? 'local';
const S3_BUCKET   = process.env.S3_BUCKET ?? 'absolvid';
const LOCAL_SEGMENTS_PATH = process.env.LOCAL_SEGMENTS_PATH ?? '/data/segments';
const WORKER_POD  = process.env.HOSTNAME ?? os.hostname();

let kafkaReady = false;
let dbReady    = false;
let producer: Producer | null = null;
let consumer: Consumer | null = null;

const app = createApp({
  get kafkaReady() { return kafkaReady; },
  get dbReady()    { return dbReady; },
  workerPod: WORKER_POD,
});
let s3: S3Client | null = null;

// ── kafka ──────────────────────────────────────────────────────────────────
async function initKafka() {
  const brokers = (process.env.KAFKA_BROKERS ?? 'kafka:9092').split(',');
  const kafka = new Kafka({ clientId: `archive-worker-${WORKER_POD}`, brokers });
  consumer = kafka.consumer({ groupId: process.env.KAFKA_GROUP_ID ?? 'archive-workers' });
  producer = kafka.producer();

  let attempts = 0;
  while (attempts < 20) {
    try {
      await consumer.connect();
      await producer.connect();
      kafkaReady = true;
      console.log('[kafka] connected');
      return;
    } catch (err) {
      attempts++;
      console.error(`[kafka] attempt ${attempts}/20:`, (err as Error).message);
      await sleep(5000);
    }
  }
  throw new Error('Kafka connection failed after 20 attempts');
}

async function subscribeKafka() {
  await consumer!.subscribe({
    topic: process.env.KAFKA_REQUESTS_TOPIC ?? 'archive-requests',
    fromBeginning: false,
  });

  await consumer!.run({
    eachMessage: async ({ message }) => {
      const raw = message.value?.toString();
      if (!raw) return;
      try {
        const req = JSON.parse(raw) as ArchiveRequest;
        console.log(`[worker] received archive request: ${req.jobId} for ${req.cameraId}`);
        await processArchiveRequest(req);
      } catch (err) {
        console.error('[worker] failed to process message:', (err as Error).message);
      }
    },
  });
}

// ── s3 ────────────────────────────────────────────────────────────────────
function initS3() {
  if (STORAGE_TYPE !== 's3') return;
  s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT ?? 'http://minio:9000',
    region:   process.env.S3_REGION   ?? 'us-east-1',
    credentials: {
      accessKeyId:     process.env.S3_ACCESS_KEY ?? 'minioadmin',
      secretAccessKey: process.env.S3_SECRET_KEY ?? 'minioadmin',
    },
    forcePathStyle: true,
  });
}

// ── types ─────────────────────────────────────────────────────────────────
interface ArchiveRequest {
  jobId:    string;
  cameraId: string;
  requestedAt: number;
}

interface JobUpdate {
  type:    'JobUpdate';
  jobId:   string;
  cameraId: string;
  status:  string;
  step?:   string;
  workerPod: string;
  timestamp: number;
  error?:  string;
  mp4Key?: string;
  fileSizeBytes?: number;
  durationSeconds?: number;
}

// ── publish update ─────────────────────────────────────────────────────────
async function publishUpdate(update: JobUpdate) {
  if (!producer) return;
  await producer.send({
    topic: process.env.KAFKA_UPDATES_TOPIC ?? 'job-updates',
    messages: [{ key: update.jobId, value: JSON.stringify(update) }],
  });
}

async function updateJobStatus(jobId: string, cameraId: string, status: string, step: string, extra?: Partial<JobUpdate>) {
  console.log(`[worker] job ${jobId} → ${status}: ${step}`);
  // camera_id is NOT NULL and Postgres checks it before ON CONFLICT, so every upsert must carry it
  await upsertJob(jobId, { status, cameraId, workerPod: WORKER_POD, ...extra });
  await publishUpdate({
    type: 'JobUpdate',
    jobId, cameraId, status, step,
    workerPod: WORKER_POD,
    timestamp: Date.now(),
    ...extra,
  });
}

// ── core pipeline ─────────────────────────────────────────────────────────
async function processArchiveRequest(req: ArchiveRequest) {
  const { jobId, cameraId } = req;
  const workDir = path.join(WORK_DIR, jobId);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    await upsertJob(jobId, { status: 'PROCESSING', cameraId, workerPod: WORKER_POD });
    await publishUpdate({ type: 'JobUpdate', jobId, cameraId, status: 'PROCESSING',
      step: 'Starting archive job', workerPod: WORKER_POD, timestamp: Date.now() });

    // Step 1: list segments
    await updateJobStatus(jobId, cameraId, 'LISTING', 'Listing .ts segments for camera');
    const tsFiles = await listSegments(cameraId);
    if (tsFiles.length === 0) {
      await updateJobStatus(jobId, cameraId, 'FAILED', 'No segments found', { error: 'No segments found' });
      return;
    }
    await upsertJob(jobId, { cameraId, segmentCount: tsFiles.length, tsFiles });

    // Step 2: download
    await updateJobStatus(jobId, cameraId, 'DOWNLOADING', `Downloading ${tsFiles.length} segment(s)`);
    const localFiles: string[] = [];
    for (const key of tsFiles) {
      const localPath = await downloadSegment(key, workDir);
      localFiles.push(localPath);
    }

    // Step 3: convert
    await updateJobStatus(jobId, cameraId, 'CONVERTING', `Converting ${localFiles.length} segment(s) to .mp4`);
    const mp4Path = await convertToMp4(localFiles, workDir, jobId);
    const stats   = fs.statSync(mp4Path);

    // Step 4: upload
    await updateJobStatus(jobId, cameraId, 'UPLOADING', 'Uploading .mp4 to storage');
    const mp4Key = await uploadMp4(mp4Path, cameraId, jobId);

    // Step 5: store in DB
    await updateJobStatus(jobId, cameraId, 'STORING', 'Writing metadata to PostgreSQL');
    const durationSec = localFiles.length * Number(process.env.SEGMENT_DURATION_S ?? 10);
    await insertArchivedVideo({
      jobId, cameraId, mp4Key,
      fileSizeBytes:    stats.size,
      durationSeconds:  durationSec,
    });
    await upsertJob(jobId, {
      status: 'COMPLETED', cameraId, mp4Key,
      fileSizeBytes: stats.size, durationSeconds: durationSec,
    });

    await publishUpdate({
      type: 'JobUpdate', jobId, cameraId, status: 'COMPLETED',
      step: 'Archive complete — video stored in PostgreSQL',
      workerPod: WORKER_POD, timestamp: Date.now(),
      mp4Key, fileSizeBytes: stats.size, durationSeconds: durationSec,
    });

    console.log(`[worker] job ${jobId} COMPLETED`);
  } catch (err) {
    const msg = (err as Error).message;
    console.error(`[worker] job ${jobId} FAILED:`, msg);
    await upsertJob(jobId, { status: 'FAILED', cameraId, errorMessage: msg });
    await publishUpdate({ type: 'JobUpdate', jobId, cameraId, status: 'FAILED',
      step: 'Job failed', workerPod: WORKER_POD, timestamp: Date.now(), error: msg });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function listSegments(cameraId: string): Promise<string[]> {
  if (STORAGE_TYPE === 's3') {
    const result = await s3!.send(new ListObjectsV2Command({
      Bucket: S3_BUCKET,
      Prefix: `segments/${cameraId}_`,
    }));
    return (result.Contents ?? []).map(o => o.Key!).filter(Boolean);
  }
  // local storage
  const files = fs.readdirSync(LOCAL_SEGMENTS_PATH)
    .filter(f => f.startsWith(cameraId) && f.endsWith('.ts'))
    .sort();
  return files.map(f => path.join(LOCAL_SEGMENTS_PATH, f));
}

async function downloadSegment(keyOrPath: string, workDir: string): Promise<string> {
  const basename = path.basename(keyOrPath);
  const dest = path.join(workDir, basename);

  if (STORAGE_TYPE === 's3') {
    const result = await s3!.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: keyOrPath }));
    await streamToFile(result.Body as NodeJS.ReadableStream, dest);
  } else {
    fs.copyFileSync(keyOrPath, dest);
  }
  return dest;
}

function streamToFile(stream: NodeJS.ReadableStream, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(dest);
    stream.pipe(ws);
    ws.on('finish', resolve);
    ws.on('error', reject);
  });
}

async function convertToMp4(tsFiles: string[], workDir: string, jobId: string): Promise<string> {
  const listFile = path.join(workDir, 'files.txt');
  const mp4Path  = path.join(workDir, `${jobId}.mp4`);

  // Write concat list
  const lines = tsFiles.map(f => `file '${f}'`).join('\n');
  fs.writeFileSync(listFile, lines);

  await runFfmpeg([
    '-y', '-f', 'concat', '-safe', '0',
    '-i', listFile,
    '-c', 'copy',
    mp4Path,
  ]);

  return mp4Path;
}

async function uploadMp4(mp4Path: string, cameraId: string, jobId: string): Promise<string> {
  const key = `archive/${cameraId}/${jobId}.mp4`;

  if (STORAGE_TYPE === 's3') {
    const body = fs.createReadStream(mp4Path);
    await s3!.send(new PutObjectCommand({ Bucket: S3_BUCKET, Key: key, Body: body, ContentType: 'video/mp4' }));
  } else {
    const destDir = path.join(process.env.LOCAL_ARCHIVE_PATH ?? '/data/archive', cameraId);
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(mp4Path, path.join(destDir, `${jobId}.mp4`));
  }

  return key;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.env.FFMPEG_CMD ?? 'ffmpeg', args, { stdio: 'pipe' });
    let stderr = '';
    proc.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${stderr.slice(-300)}`)));
    proc.on('error', reject);
  });
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// ── startup ───────────────────────────────────────────────────────────────
(async () => {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  initS3();

  // DB init with retries
  let dbAttempts = 0;
  while (dbAttempts < 20) {
    try {
      await pool.query('SELECT 1');
      await initDb();
      dbReady = true;
      console.log('[db] connected');
      break;
    } catch (err) {
      dbAttempts++;
      console.error(`[db] attempt ${dbAttempts}/20:`, (err as Error).message);
      await sleep(5000);
    }
  }

  await initKafka();
  await subscribeKafka();

  app.listen(PORT, () => console.log(`[http] archive-worker listening on :${PORT} (pod: ${WORKER_POD})`));
})();
