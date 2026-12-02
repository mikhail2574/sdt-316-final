import express from 'express';

export type WorkerState = {
  kafkaReady: boolean;
  dbReady:    boolean;
  workerPod:  string;
};

export function createApp(state: WorkerState) {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'archive-worker', pod: state.workerPod });
  });

  app.get('/ready', (_req, res) => {
    if (!state.kafkaReady || !state.dbReady) {
      res.status(503).json({ status: 'not ready', kafka: state.kafkaReady, db: state.dbReady });
      return;
    }
    res.json({ status: 'ready' });
  });

  return app;
}
