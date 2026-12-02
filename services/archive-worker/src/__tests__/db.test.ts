// Tests for db module — pool is mocked so no real Postgres needed

jest.mock('pg', () => {
  const mockQuery = jest.fn();
  const Pool = jest.fn(() => ({ query: mockQuery }));
  return { Pool };
});

jest.mock('dotenv', () => ({ config: jest.fn() }));

import { pool, upsertJob, insertArchivedVideo } from '../db';

const mockQuery = (pool as unknown as { query: jest.Mock }).query;

beforeEach(() => {
  mockQuery.mockClear();
});

describe('upsertJob', () => {
  it('calls pool.query once', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await upsertJob('job-123', { status: 'PROCESSING', cameraId: 'cam-1' });
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('includes jobId as first param', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await upsertJob('job-abc', { status: 'COMPLETED' });
    const [, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(params[0]).toBe('job-abc');
  });

  it('includes status in query params', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await upsertJob('job-xyz', { status: 'FAILED' });
    const [, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(params).toContain('FAILED');
  });

  it('uses ON CONFLICT upsert SQL', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await upsertJob('job-1', { status: 'LISTING' });
    const [sql] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/ON CONFLICT/i);
  });

  it('propagates query error', async () => {
    mockQuery.mockRejectedValueOnce(new Error('connection refused'));
    await expect(upsertJob('j', { status: 'X' })).rejects.toThrow('connection refused');
  });
});

describe('insertArchivedVideo', () => {
  it('calls pool.query once', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await insertArchivedVideo({
      jobId: 'job-1', cameraId: 'cam-1',
      mp4Key: 'archive/cam-1/job-1.mp4',
      fileSizeBytes: 102400, durationSeconds: 10,
    });
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('inserts correct cameraId', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await insertArchivedVideo({
      jobId: 'j', cameraId: 'cam-3',
      mp4Key: 'k', fileSizeBytes: 1, durationSeconds: 5,
    });
    const [, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(params).toContain('cam-3');
  });

  it('inserts mp4Key into params', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await insertArchivedVideo({
      jobId: 'j', cameraId: 'c',
      mp4Key: 'archive/cam-2/job-99.mp4',
      fileSizeBytes: 1, durationSeconds: 1,
    });
    const [, params] = mockQuery.mock.calls[0] as [string, unknown[]];
    expect(params).toContain('archive/cam-2/job-99.mp4');
  });
});
