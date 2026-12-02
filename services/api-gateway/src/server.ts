import dotenv from 'dotenv';
import * as os from 'os';
import { Pool } from 'pg';
import { Kafka, Producer, Consumer } from 'kafkajs';
import * as k8s from '@kubernetes/client-node';
import { createApp } from './app';

dotenv.config();

const PORT = Number(process.env.PORT ?? 3000);

// ── postgres ──────────────────────────────────────────────────────────────
const db = new Pool({
  host:     process.env.POSTGRES_HOST     ?? 'postgres',
  port:     Number(process.env.POSTGRES_PORT ?? 5432),
  database: process.env.POSTGRES_DATABASE ?? 'absolvid',
  user:     process.env.POSTGRES_USER     ?? 'absolvid',
  password: process.env.POSTGRES_PASSWORD ?? 'absolvid',
});

let dbReady = false;
async function waitForDb() {
  for (let i = 0; i < 20; i++) {
    try { await db.query('SELECT 1'); dbReady = true; return; }
    catch { await sleep(5000); }
  }
}

// ── kafka ─────────────────────────────────────────────────────────────────
let producer: Producer | null = null;
const sseClients = new Set<import('express').Response>();

function broadcastSSE(data: string) {
  for (const client of sseClients) {
    client.write(`data: ${data}\n\n`);
  }
}

async function initKafka() {
  const brokers = (process.env.KAFKA_BROKERS ?? 'kafka:9092').split(',');
  const kafka   = new Kafka({ clientId: 'api-gateway', brokers });
  producer      = kafka.producer();
  // one group per replica: every gateway pod must receive every update for its own SSE clients
  const consumer: Consumer = kafka.consumer({ groupId: `api-gateway-sse-${os.hostname()}` });

  for (let i = 0; i < 15; i++) {
    try {
      await producer.connect();
      await consumer.connect();
      console.log('[kafka] connected');
      break;
    } catch {
      await sleep(5000);
    }
  }

  await consumer.subscribe({
    topic: process.env.KAFKA_UPDATES_TOPIC ?? 'job-updates',
    fromBeginning: false,
  });

  await consumer.run({
    eachMessage: async ({ message }) => {
      const data = message.value?.toString();
      if (data) broadcastSSE(data);
    },
  });
}

// ── kubernetes ────────────────────────────────────────────────────────────
let k8sApi: k8s.CoreV1Api | null = null;
function initK8s() {
  try {
    const kc = new k8s.KubeConfig();
    try { kc.loadFromCluster(); } catch { kc.loadFromDefault(); }
    k8sApi = kc.makeApiClient(k8s.CoreV1Api);
    console.log('[k8s] client ready');
  } catch (err) {
    console.warn('[k8s] not available:', (err as Error).message);
  }
}

// ── build app ────────────────────────────────────────────────────────────
const app = createApp({
  db,
  getProducer: () => producer,
  getK8sApi:   () => k8sApi,
  broadcast:   broadcastSSE,
  isDbReady:   () => dbReady,
  onSseClient: (req, res) => {
    sseClients.add(res);
    const keepAlive = setInterval(() => { res.write(':keepalive\n\n'); }, 15_000);
    req.on('close', () => { clearInterval(keepAlive); sseClients.delete(res); });
  },
}, process.env.FRONTEND_DIST ?? '');

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

// ── startup ───────────────────────────────────────────────────────────────
(async () => {
  initK8s();
  await waitForDb();
  await initKafka();
  app.listen(PORT, () => console.log(`[http] api-gateway listening on :${PORT}`));
})();
