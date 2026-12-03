import express from 'express';

export const CAMERAS = [
  { id: 'cam-1', label: 'Entrance',    hue: 0 },
  { id: 'cam-2', label: 'Parking',     hue: 120 },
  { id: 'cam-3', label: 'Server Room', hue: 240 },
] as const;

export type Camera = typeof CAMERAS[number];

export type StreamState = { runningStreams: () => number };

export function createApp(state: StreamState) {
  const app = express();

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'stream-simulator' });
  });

  app.get('/ready', (_req, res) => {
    const running = state.runningStreams();
    if (running < CAMERAS.length) {
      res.status(503).json({ status: 'not ready', running, expected: CAMERAS.length });
      return;
    }
    res.json({ status: 'ready', running });
  });

  app.get('/cameras', (_req, res) => {
    res.json(CAMERAS);
  });

  return app;
}

export type HlsOptions = {
  outDir: string;
  segmentSeconds: number;
  keepSegments: number;   // segments kept on disk for archiving (beyond the live playlist)
  source?: string;        // optional video file to loop instead of the generated test feed
};

/**
 * ffmpeg arguments for one continuous camera feed written as HLS:
 *   <outDir>/<cam>.m3u8 (live playlist) + <outDir>/<cam>_<epoch>.ts (segments).
 * Epoch-named segments sort chronologically, which the archive-worker relies on.
 */
export function buildFfmpegArgs(camera: Camera, opts: HlsOptions): string[] {
  const fps = 15;
  const input = opts.source
    ? ['-re', '-stream_loop', '-1', '-i', opts.source]
    : ['-re', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=${fps}`];

  const osd = [
    `drawtext=text='CAM-${camera.id.split('-')[1]} ${camera.label.toUpperCase()}':x=12:y=12:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=6`,
    `drawtext=text='%{localtime\\:%F %T}':x=w-tw-12:y=h-th-12:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=6`,
  ];
  const filters = [`scale=640:360`, `fps=${fps}`, ...(opts.source ? [] : [`hue=h=${camera.hue}`]), ...osd].join(',');

  return [
    '-hide_banner', '-loglevel', 'error',
    ...input,
    '-an',
    '-vf', filters,
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    // a keyframe at every segment boundary so segments can be cut and concatenated losslessly
    '-force_key_frames', `expr:gte(t,n_forced*${opts.segmentSeconds})`, '-sc_threshold', '0',
    '-f', 'hls',
    '-hls_time', String(opts.segmentSeconds),
    '-hls_list_size', '6',
    '-hls_delete_threshold', String(opts.keepSegments),
    '-hls_flags', 'delete_segments+temp_file+independent_segments',
    '-strftime', '1',
    '-hls_segment_filename', `${opts.outDir}/${camera.id}_%s.ts`,
    `${opts.outDir}/${camera.id}.m3u8`,
  ];
}
