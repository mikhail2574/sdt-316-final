import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

export const pool = new Pool({
  host:     process.env.POSTGRES_HOST     ?? 'postgres',
  port:     Number(process.env.POSTGRES_PORT ?? 5432),
  database: process.env.POSTGRES_DATABASE ?? 'absolvid',
  user:     process.env.POSTGRES_USER     ?? 'absolvid',
  password: process.env.POSTGRES_PASSWORD ?? 'absolvid',
});

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS archive_jobs (
      id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      camera_id    VARCHAR(50) NOT NULL,
      status       VARCHAR(20) NOT NULL DEFAULT 'PENDING',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      segment_count INTEGER,
      ts_files     TEXT[],
      mp4_key      VARCHAR(500),
      file_size_bytes BIGINT,
      duration_seconds INTEGER,
      error_message TEXT,
      worker_pod   VARCHAR(100)
    );
    CREATE TABLE IF NOT EXISTS archived_videos (
      id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
      job_id          UUID        REFERENCES archive_jobs(id),
      camera_id       VARCHAR(50) NOT NULL,
      mp4_key         VARCHAR(500) NOT NULL,
      file_size_bytes BIGINT,
      duration_seconds INTEGER,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  console.log('[db] schema ready');
}

export async function upsertJob(jobId: string, fields: Partial<{
  status: string; cameraId: string; segmentCount: number; tsFiles: string[];
  mp4Key: string; fileSizeBytes: number; durationSeconds: number;
  errorMessage: string; workerPod: string;
}>) {
  const cols: string[] = ['id'];
  const vals: unknown[] = [jobId];
  const updates: string[] = ['updated_at = NOW()'];

  const push = (col: string, val: unknown) => {
    vals.push(val);
    cols.push(col);
    updates.push(`${col} = $${vals.length}`);
  };

  if (fields.status        != null) push('status',           fields.status);
  if (fields.cameraId      != null) push('camera_id',        fields.cameraId);
  if (fields.segmentCount  != null) push('segment_count',    fields.segmentCount);
  if (fields.tsFiles       != null) push('ts_files',         fields.tsFiles);
  if (fields.mp4Key        != null) push('mp4_key',          fields.mp4Key);
  if (fields.fileSizeBytes != null) push('file_size_bytes',  fields.fileSizeBytes);
  if (fields.durationSeconds != null) push('duration_seconds', fields.durationSeconds);
  if (fields.errorMessage  != null) push('error_message',    fields.errorMessage);
  if (fields.workerPod     != null) push('worker_pod',       fields.workerPod);

  const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
  const conflictSet  = updates.join(', ');

  await pool.query(
    `INSERT INTO archive_jobs (${cols.join(', ')}) VALUES (${placeholders})
     ON CONFLICT (id) DO UPDATE SET ${conflictSet}`,
    vals,
  );
}

export async function insertArchivedVideo(fields: {
  jobId: string; cameraId: string; mp4Key: string;
  fileSizeBytes: number; durationSeconds: number;
}) {
  await pool.query(
    `INSERT INTO archived_videos (job_id, camera_id, mp4_key, file_size_bytes, duration_seconds)
     VALUES ($1, $2, $3, $4, $5)`,
    [fields.jobId, fields.cameraId, fields.mp4Key, fields.fileSizeBytes, fields.durationSeconds],
  );
}
