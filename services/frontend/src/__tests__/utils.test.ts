import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CAMERAS, PIPELINE, statusLabel, statusTone, jobProgress, isFinished,
  formatBytes, formatDuration, formatRelative, podShortName, liveUrl, archiveUrl,
} from '../utils';

describe('DEFAULT_CAMERAS', () => {
  it('matches the three backend cameras', () => {
    expect(DEFAULT_CAMERAS.map(c => c.id)).toEqual(['cam-1', 'cam-2', 'cam-3']);
  });

  it('has a label and a hex color for each camera', () => {
    for (const cam of DEFAULT_CAMERAS) {
      expect(cam.label.length).toBeGreaterThan(0);
      expect(cam.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('job status helpers', () => {
  it('labels statuses in plain language', () => {
    expect(statusLabel('CONVERTING')).toBe('Encoding');
    expect(statusLabel('COMPLETED')).toBe('Saved');
    expect(statusLabel('SOMETHING_NEW')).toBe('SOMETHING_NEW');
  });

  it('maps statuses to tones', () => {
    expect(statusTone('COMPLETED')).toBe('success');
    expect(statusTone('FAILED')).toBe('danger');
    expect(statusTone('PENDING')).toBe('neutral');
    expect(statusTone('CONVERTING')).toBe('progress');
    expect(statusTone('UNKNOWN')).toBe('info');
  });

  it('computes pipeline progress from 0 to 1', () => {
    expect(jobProgress('PENDING')).toBe(0);
    expect(jobProgress('COMPLETED')).toBe(1);
    expect(jobProgress(PIPELINE[3])).toBeCloseTo(3 / 7);
    expect(jobProgress('FAILED')).toBe(0);
  });

  it('knows which statuses are final', () => {
    expect(isFinished('COMPLETED')).toBe(true);
    expect(isFinished('FAILED')).toBe(true);
    expect(isFinished('STORING')).toBe(false);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 B'], [512, '512 B'], [1536, '1.5 KB'], [20 * 1024, '20 KB'], [3.2 * 1024 * 1024, '3.2 MB'],
  ])('%d → %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });

  it('treats invalid input as zero', () => {
    expect(formatBytes(NaN)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
  });
});

describe('formatDuration', () => {
  it.each([[0, '0:00'], [9, '0:09'], [60, '1:00'], [75.4, '1:15'], [3600, '60:00']])('%d s → %s', (s, text) => {
    expect(formatDuration(s)).toBe(text);
  });
});

describe('formatRelative', () => {
  const now = new Date('2026-12-03T12:00:00Z').getTime();
  it.each([
    ['2026-12-03T11:59:58Z', 'just now'],
    ['2026-12-03T11:59:30Z', '30 s ago'],
    ['2026-12-03T11:55:00Z', '5 min ago'],
    ['2026-12-03T09:00:00Z', '3 h ago'],
  ])('%s → %s', (date, text) => {
    expect(formatRelative(date, now)).toBe(text);
  });
});

describe('podShortName', () => {
  it('returns the random suffix of a Kubernetes pod name', () => {
    expect(podShortName('archive-worker-7bf8b89fbc-gfp29')).toBe('gfp29');
  });

  it('returns the name unchanged when it has no dashes', () => {
    expect(podShortName('worker')).toBe('worker');
  });
});

describe('media URLs', () => {
  it('points live streams at the HLS playlist served by nginx', () => {
    expect(liveUrl('cam-2')).toBe('/media/live/cam-2.m3u8');
  });

  it('maps an archive key to its download URL', () => {
    expect(archiveUrl('archive/cam-1/abc.mp4')).toBe('/media/archive/cam-1/abc.mp4');
    expect(archiveUrl('/archive/cam-1/abc.mp4')).toBe('/media/archive/cam-1/abc.mp4');
  });
});
