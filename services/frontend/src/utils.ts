export interface Camera { id: string; label: string; color: string; }

/** Used until /api/streams answers, so the camera grid never renders empty. */
export const DEFAULT_CAMERAS: Camera[] = [
  { id: 'cam-1', label: 'Entrance',    color: '#e5484d' },
  { id: 'cam-2', label: 'Parking',     color: '#30a46c' },
  { id: 'cam-3', label: 'Server Room', color: '#3e63dd' },
];

export type Tone = 'neutral' | 'info' | 'progress' | 'success' | 'danger';

/** Pipeline order as emitted by the archive-worker. */
export const PIPELINE: string[] = [
  'PENDING', 'PROCESSING', 'LISTING', 'DOWNLOADING', 'CONVERTING', 'UPLOADING', 'STORING', 'COMPLETED',
];

const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Queued', PROCESSING: 'Picked up', LISTING: 'Finding footage', DOWNLOADING: 'Copying segments',
  CONVERTING: 'Encoding', UPLOADING: 'Saving', STORING: 'Indexing', COMPLETED: 'Saved', FAILED: 'Failed',
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

export function statusTone(status: string): Tone {
  if (status === 'COMPLETED') return 'success';
  if (status === 'FAILED') return 'danger';
  if (status === 'PENDING') return 'neutral';
  return PIPELINE.includes(status) ? 'progress' : 'info';
}

/** 0..1 share of the pipeline a job has passed; failed jobs keep their last position. */
export function jobProgress(status: string): number {
  const i = PIPELINE.indexOf(status);
  return i < 0 ? 0 : i / (PIPELINE.length - 1);
}

export function isFinished(status: string): boolean {
  return status === 'COMPLETED' || status === 'FAILED';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/** 75 → "1:15" */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function formatRelative(date: Date | string | number, now: number = Date.now()): string {
  const diff = Math.round((now - new Date(date).getTime()) / 1000);
  if (diff < 10) return 'just now';
  if (diff < 60) return `${diff} s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return new Date(date).toLocaleDateString();
}

/** "archive-worker-7bf8b89fbc-gfp29" → "gfp29" */
export function podShortName(podName: string): string {
  return podName.split('-').pop() || podName;
}

export function liveUrl(cameraId: string): string {
  return `/media/live/${cameraId}.m3u8`;
}

/** mp4 key "archive/cam-1/<job>.mp4" → "/media/archive/cam-1/<job>.mp4" */
export function archiveUrl(mp4Key: string): string {
  return `/media/${mp4Key.replace(/^\/+/, '')}`;
}
