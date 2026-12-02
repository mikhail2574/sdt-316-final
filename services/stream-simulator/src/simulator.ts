import dotenv from 'dotenv';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { Kafka, Producer } from 'kafkajs';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { CAMERAS, createApp } from './app';

dotenv.config();

const PORT = Number(process.env.PORT ?? 3001);
const SEGMENT_INTERVAL_MS = Number(process.env.SEGMENT_INTERVAL_MS ?? 30_000);
const SEGMENT_DURATION_S = Number(process.env.SEGMENT_DURATION_S ?? 10);
const STORAGE_PATH = process.env.STORAGE_PATH ?? '/data/segments';
const STORAGE_TYPE = process.env.STORAGE_TYPE ?? 'local'; // 'local' | 's3'
const S3_BUCKET = process.env.S3_BUCKET ?? 'absolvid';
const S3_ENDPOINT = process.env.S3_ENDPOINT ?? 'http://minio:9000';

let kafkaReady = false;
let producer: Producer | null = null;
let s3Client: S3Client | null = null;

const app = createApp({ get kafkaReady() { return kafkaReady; } });

// ── kafka ────────────────────────────────────────────────────────────────────
async function initKafka() {
  const brokers = (process.env.KAFKA_BROKERS ?? 'kafka:9092').split(',');
  const kafka = new Kafka({ clientId: 'stream-simulator', brokers });
  producer = kafka.producer();

  let attempts = 0;
  while (attempts < 15) {
    try {
      await producer.connect();
      kafkaReady = true;
      console.log('[kafka] connected');
      return;
    } catch (err) {
      attempts++;
      console.error(`[kafka] connection attempt ${attempts}/15 failed:`, (err as Error).message);
      await sleep(4000);
    }
  }
  console.error('[kafka] could not connect after 15 attempts, segments will still be generated');
}

// ── s3 ───────────────────────────────────────────────────────────────────────
function initS3() {
  if (STORAGE_TYPE !== 's3') return;
  s3Client = new S3Client({
    endpoint: S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? 'minioadmin',
      secretAccessKey: process.env.S3_SECRET_KEY ?? 'minioadmin',
    },
    forcePathStyle: true,
  });
  console.log('[s3] client ready');
}

// ── ffmpeg segment generation ────────────────────────────────────────────────
async function generateSegment(camera: typeof CAMERAS[number]): Promise<string> {
  const timestamp = Date.now();
  const filename  = `${camera.id}_${timestamp}.ts`;
  const filepath  = path.join(STORAGE_PATH, filename);
  const drawtext  = `drawtext=text='${camera.label} | %{localtime\\:%T}':fontcolor=white:fontsize=18:x=10:y=10`;

  await runFfmpeg([
    '-f', 'lavfi',
    '-i', `color=c=${camera.color}:size=640x360:rate=10`,
    '-vf', drawtext,
    '-t', String(SEGMENT_DURATION_S),
    '-c:v', 'libx264', '-preset', 'ultrafast',
    '-y', filepath,
  ]);

  console.log(`[sim] generated ${filename}`);
  return filename;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.env.FFMPEG_CMD ?? 'ffmpeg', args, { stdio: 'pipe' });
    let stderr = '';
    proc.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-300)}`));
    });
    proc.on('error', reject);
  });
}

// ── upload ───────────────────────────────────────────────────────────────────
async function uploadToS3(filename: string, filepath: string): Promise<string> {
  const key = `segments/${filename}`;
  const body = fs.createReadStream(filepath);
  await s3Client!.send(new PutObjectCommand({ Bucket: S3_BUCKET, Key: key, Body: body }));
  fs.unlinkSync(filepath);
  return key;
}

// ── publish kafka event ───────────────────────────────────────────────────────
async function publishSegmentReady(camera: typeof CAMERAS[number], filename: string, storagePath: string) {
  if (!producer) return;
  const payload = {
    type: 'SegmentReady',
    cameraId: camera.id,
    cameraLabel: camera.label,
    filename,
    storagePath,
    storageType: STORAGE_TYPE,
    generatedAt: Date.now(),
    durationSeconds: SEGMENT_DURATION_S,
  };
  await producer.send({
    topic: process.env.KAFKA_SEGMENTS_TOPIC ?? 'stream-segments',
    messages: [{ key: camera.id, value: JSON.stringify(payload) }],
  });
  console.log(`[kafka] published SegmentReady for ${camera.id}`);
}

// ── main loop ─────────────────────────────────────────────────────────────────
async function runSimulator() {
  fs.mkdirSync(STORAGE_PATH, { recursive: true });

  for (const camera of CAMERAS) {
    setInterval(() => simulateCamera(camera), SEGMENT_INTERVAL_MS);
    // stagger start
    await sleep(1000);
    simulateCamera(camera);
  }
}

async function simulateCamera(camera: typeof CAMERAS[number]) {
  try {
    const filename = await generateSegment(camera);
    let storagePath: string;

    if (STORAGE_TYPE === 's3') {
      storagePath = await uploadToS3(filename, path.join(STORAGE_PATH, filename));
    } else {
      storagePath = `segments/${filename}`;
    }

    await publishSegmentReady(camera, filename, storagePath);
  } catch (err) {
    console.error(`[sim] error for ${camera.id}:`, (err as Error).message);
  }
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// ── startup ───────────────────────────────────────────────────────────────────
(async () => {
  initS3();
  await initKafka();
  await runSimulator();

  app.listen(PORT, () => console.log(`[http] stream-simulator listening on :${PORT}`));
})();
