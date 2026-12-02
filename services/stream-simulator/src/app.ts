import express from 'express';

export const CAMERAS = [
  { id: 'cam-1', color: 'red',   label: 'Camera 1 — Entrance' },
  { id: 'cam-2', color: 'green', label: 'Camera 2 — Parking' },
  { id: 'cam-3', color: 'blue',  label: 'Camera 3 — Server Room' },
] as const;

export type ReadyState = { kafkaReady: boolean };

export function createApp(state: ReadyState) {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'stream-simulator' });
  });

  app.get('/ready', (_req, res) => {
    if (!state.kafkaReady) {
      res.status(503).json({ status: 'not ready', reason: 'kafka not connected' });
      return;
    }
    res.json({ status: 'ready' });
  });

  app.get('/cameras', (_req, res) => {
    res.json(CAMERAS);
  });

  return app;
}

export function buildSegmentFilename(cameraId: string, timestamp: number): string {
  return `${cameraId}_${timestamp}.ts`;
}
