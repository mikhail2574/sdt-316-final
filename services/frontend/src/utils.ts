export const CAMERAS = [
  { id: 'cam-1', label: 'Entrance',    color: '#e74c3c' },
  { id: 'cam-2', label: 'Parking',     color: '#2ecc71' },
  { id: 'cam-3', label: 'Server Room', color: '#3498db' },
] as const;

export const STATUS_CLASS: Record<string, string> = {
  PENDING:     'badge-purple',
  PROCESSING:  'badge-blue',
  LISTING:     'badge-blue',
  DOWNLOADING: 'badge-blue',
  CONVERTING:  'badge-yellow',
  UPLOADING:   'badge-yellow',
  STORING:     'badge-yellow',
  COMPLETED:   'badge-green',
  FAILED:      'badge-red',
};

export function getStatusClass(status: string): string {
  return STATUS_CLASS[status] ?? 'badge-blue';
}

export function formatFileSize(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export function getPodShortName(podName: string): string {
  return podName.split('-').slice(-1)[0] ?? podName;
}

export function formatDuration(seconds: number): string {
  return `${seconds}s`;
}
