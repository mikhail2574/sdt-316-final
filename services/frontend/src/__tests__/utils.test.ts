import { describe, it, expect } from 'vitest';
import {
  CAMERAS,
  STATUS_CLASS,
  getStatusClass,
  formatFileSize,
  getPodShortName,
  formatDuration,
} from '../utils';

// ── CAMERAS ───────────────────────────────────────────────────────────────

describe('CAMERAS', () => {
  it('has exactly 3 entries', () => {
    expect(CAMERAS).toHaveLength(3);
  });

  it('has no duplicate ids', () => {
    const ids = CAMERAS.map(c => c.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('each camera has id, label and color', () => {
    for (const cam of CAMERAS) {
      expect(cam).toHaveProperty('id');
      expect(cam).toHaveProperty('label');
      expect(cam).toHaveProperty('color');
      expect(cam.label.length).toBeGreaterThan(0);
    }
  });

  it('ids are cam-1, cam-2, cam-3', () => {
    expect(CAMERAS.map(c => c.id)).toEqual(['cam-1', 'cam-2', 'cam-3']);
  });

  it('colors are valid hex strings', () => {
    for (const cam of CAMERAS) {
      expect(cam.color).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});

// ── STATUS_CLASS ──────────────────────────────────────────────────────────

describe('STATUS_CLASS', () => {
  it('maps COMPLETED to badge-green', () => {
    expect(STATUS_CLASS['COMPLETED']).toBe('badge-green');
  });

  it('maps FAILED to badge-red', () => {
    expect(STATUS_CLASS['FAILED']).toBe('badge-red');
  });

  it('maps PENDING to badge-purple', () => {
    expect(STATUS_CLASS['PENDING']).toBe('badge-purple');
  });

  it('maps CONVERTING to badge-yellow', () => {
    expect(STATUS_CLASS['CONVERTING']).toBe('badge-yellow');
  });

  it('maps PROCESSING to badge-blue', () => {
    expect(STATUS_CLASS['PROCESSING']).toBe('badge-blue');
  });
});

// ── getStatusClass ────────────────────────────────────────────────────────

describe('getStatusClass', () => {
  it('returns correct class for known statuses', () => {
    expect(getStatusClass('COMPLETED')).toBe('badge-green');
    expect(getStatusClass('FAILED')).toBe('badge-red');
    expect(getStatusClass('PENDING')).toBe('badge-purple');
  });

  it('falls back to badge-blue for unknown status', () => {
    expect(getStatusClass('UNKNOWN_STATUS')).toBe('badge-blue');
    expect(getStatusClass('')).toBe('badge-blue');
  });

  it('is case-sensitive (lowercase not matched)', () => {
    expect(getStatusClass('completed')).toBe('badge-blue');
  });
});

// ── formatFileSize ────────────────────────────────────────────────────────

describe('formatFileSize', () => {
  it('formats 1024 bytes as 1 KB', () => {
    expect(formatFileSize(1024)).toBe('1 KB');
  });

  it('formats 102400 bytes as 100 KB', () => {
    expect(formatFileSize(102400)).toBe('100 KB');
  });

  it('formats 0 bytes as 0 KB', () => {
    expect(formatFileSize(0)).toBe('0 KB');
  });

  it('rounds down (toFixed 0)', () => {
    expect(formatFileSize(1500)).toBe('1 KB');
  });

  it('always ends in KB', () => {
    expect(formatFileSize(999999)).toMatch(/KB$/);
  });
});

// ── getPodShortName ───────────────────────────────────────────────────────

describe('getPodShortName', () => {
  it('returns the last segment of a pod name', () => {
    expect(getPodShortName('archive-worker-abc12')).toBe('abc12');
  });

  it('works with a name that has no dashes', () => {
    expect(getPodShortName('mypod')).toBe('mypod');
  });

  it('handles Kubernetes-style names with hash suffix', () => {
    expect(getPodShortName('archive-worker-7d4f9b6c8-xpqrt')).toBe('xpqrt');
  });
});

// ── formatDuration ────────────────────────────────────────────────────────

describe('formatDuration', () => {
  it('formats 10 seconds', () => {
    expect(formatDuration(10)).toBe('10s');
  });

  it('formats 0 seconds', () => {
    expect(formatDuration(0)).toBe('0s');
  });

  it('formats 3600 seconds', () => {
    expect(formatDuration(3600)).toBe('3600s');
  });

  it('always ends in s', () => {
    expect(formatDuration(999)).toMatch(/s$/);
  });
});
