import React, { useEffect, useRef, useState, useCallback } from 'react';

const API = import.meta.env.VITE_API_URL ?? '';

// ── types ─────────────────────────────────────────────────────────────────
interface Camera { id: string; label: string; color: string; }

interface JobEvent {
  type:      string;
  jobId?:    string;
  cameraId?: string;
  status?:   string;
  step?:     string;
  workerPod?: string;
  timestamp: number;
  error?:    string;
  mp4Key?:   string;
  fileSizeBytes?: number;
  durationSeconds?: number;
  event?: string;
  podName?: string;
  message?: string;
}

interface ArchivedVideo {
  id: string;
  camera_id: string;
  mp4_key: string;
  file_size_bytes: number;
  duration_seconds: number;
  created_at: string;
  worker_pod: string;
}

interface Pod {
  name: string;
  phase: string;
  ready: boolean;
  node: string;
}

const CAMERAS: Camera[] = [
  { id: 'cam-1', label: 'Entrance',    color: '#e74c3c' },
  { id: 'cam-2', label: 'Parking',     color: '#2ecc71' },
  { id: 'cam-3', label: 'Server Room', color: '#3498db' },
];

// ── StreamCanvas ──────────────────────────────────────────────────────────
function StreamCanvas({ camera, archiving }: { camera: Camera; archiving: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    let raf = 0;

    const draw = () => {
      const W = c.width, H = c.height;
      const t = Date.now();

      // base color
      ctx.fillStyle = camera.color;
      ctx.globalAlpha = 0.3;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;

      // scanlines
      ctx.strokeStyle = 'rgba(0,0,0,0.15)';
      ctx.lineWidth = 1;
      for (let y = 0; y < H; y += 4) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }

      // noise simulation
      const noiseImg = ctx.createImageData(W, H);
      for (let i = 0; i < noiseImg.data.length; i += 4) {
        const v = Math.random() * 15;
        noiseImg.data[i] = noiseImg.data[i+1] = noiseImg.data[i+2] = v;
        noiseImg.data[i+3] = 20;
      }
      ctx.putImageData(noiseImg, 0, 0);

      // bottom bar
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(0, H - 28, W, 28);

      // camera ID
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 11px monospace';
      ctx.fillText(`CAM-${camera.id.split('-')[1]} | ${camera.label.toUpperCase()}`, 8, H - 10);

      // timestamp
      const ts = new Date(t).toLocaleTimeString('en-GB', { hour12: false });
      ctx.textAlign = 'right';
      ctx.fillText(ts, W - 8, H - 10);
      ctx.textAlign = 'left';

      // archiving overlay
      if (archiving) {
        ctx.fillStyle = 'rgba(248,81,73,0.15)';
        ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = '#f85149';
        ctx.lineWidth = 2;
        ctx.strokeRect(1, 1, W - 2, H - 2);
        ctx.fillStyle = '#f85149';
        ctx.font = 'bold 10px monospace';
        ctx.fillText('⏺ ARCHIVING', 8, 18);
      }

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [camera, archiving]);

  return <canvas ref={ref} width={640} height={360} style={{ display: 'block', width: '100%', height: '100%' }} />;
}

// ── status badge ──────────────────────────────────────────────────────────
const STATUS_CLASS: Record<string, string> = {
  PENDING: 'badge-purple', PROCESSING: 'badge-blue', LISTING: 'badge-blue',
  DOWNLOADING: 'badge-blue', CONVERTING: 'badge-yellow', UPLOADING: 'badge-yellow',
  STORING: 'badge-yellow', COMPLETED: 'badge-green', FAILED: 'badge-red',
};

function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${STATUS_CLASS[status] ?? 'badge-blue'}`}>{status}</span>;
}

// ── StreamCard ────────────────────────────────────────────────────────────
function StreamCard({ camera, onArchive, archiving }: {
  camera: Camera;
  onArchive: (id: string) => void;
  archiving: boolean;
}) {
  return (
    <div className="card stream-card">
      <div className="stream-canvas-wrap">
        <StreamCanvas camera={camera} archiving={archiving} />
        <div className="stream-rec-dot" />
      </div>
      <div className="stream-footer">
        <span className="stream-label">📷 {camera.label}</span>
        <button
          className="btn btn-primary"
          disabled={archiving}
          onClick={() => onArchive(camera.id)}
        >
          {archiving ? '⏳ Archiving…' : '⏺ Archive'}
        </button>
      </div>
    </div>
  );
}

// ── EventFeed ─────────────────────────────────────────────────────────────
function EventFeed({ events }: { events: JobEvent[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [events]);

  if (events.length === 0) {
    return <div className="empty">Waiting for events…<br />Click Archive on a stream to start.</div>;
  }

  return (
    <div className="event-feed" ref={ref}>
      {events.map((e, i) => {
        if (e.type === 'ChaosEvent') {
          return (
            <div key={i} className="chaos-event">
              💀 {e.message}
            </div>
          );
        }
        return (
          <div key={i} className="event-item">
            <div className="event-top">
              <span className="font-mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
                {e.cameraId}
              </span>
              <StatusBadge status={e.status ?? ''} />
              <span className="event-time">
                {new Date(e.timestamp).toLocaleTimeString('en-GB', { hour12: false })}
              </span>
            </div>
            {e.step && <div className="event-step">{e.step}</div>}
            {e.workerPod && e.workerPod !== 'api-gateway' && (
              <div className="event-pod">pod: {e.workerPod}</div>
            )}
            {e.error && <div style={{ color: 'var(--danger)', fontSize: 11 }}>{e.error}</div>}
          </div>
        );
      })}
    </div>
  );
}

// ── ArchivedTable ─────────────────────────────────────────────────────────
function ArchivedTable({ videos }: { videos: ArchivedVideo[] }) {
  if (videos.length === 0) return <div className="empty">No archived videos yet.</div>;

  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Camera</th>
            <th>Duration</th>
            <th>Size</th>
            <th>Key</th>
            <th>Pod</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          {videos.map(v => (
            <tr key={v.id}>
              <td><span className="badge badge-blue">{v.camera_id}</span></td>
              <td>{v.duration_seconds}s</td>
              <td>{(v.file_size_bytes / 1024).toFixed(0)} KB</td>
              <td className="font-mono" style={{ fontSize: 10, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {v.mp4_key}
              </td>
              <td className="font-mono" style={{ fontSize: 10 }}>{v.worker_pod?.split('-').slice(-1)[0]}</td>
              <td style={{ fontSize: 11 }}>{new Date(v.created_at).toLocaleTimeString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── ChaosPanel ────────────────────────────────────────────────────────────
function ChaosPanel({ onKill }: { onKill: () => void }) {
  const [pods, setPods]       = useState<Pod[]>([]);
  const [killing, setKilling] = useState(false);
  const [lastKill, setLastKill] = useState('');

  const fetchPods = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/pods`);
      const d = await r.json();
      setPods(d.pods ?? []);
    } catch {}
  }, []);

  useEffect(() => {
    fetchPods();
    const t = setInterval(fetchPods, 5000);
    return () => clearInterval(t);
  }, [fetchPods]);

  const handleKill = async () => {
    setKilling(true);
    try {
      const r = await fetch(`${API}/api/chaos/kill-pod`, { method: 'POST' });
      const d = await r.json();
      setLastKill(d.killed ?? d.error ?? 'done');
      onKill();
      setTimeout(fetchPods, 3000);
    } catch (e) {
      setLastKill('Error: ' + (e as Error).message);
    } finally {
      setKilling(false);
    }
  };

  return (
    <div className="card chaos-panel">
      <div className="chaos-header">
        <span style={{ fontSize: '1.1rem' }}>🐒</span>
        <div>
          <h2 style={{ margin: 0 }}>Chaos Monkey</h2>
          <div className="chaos-warning">Kill a random pod — watch Kubernetes self-heal</div>
        </div>
        <button className="btn btn-danger" onClick={handleKill} disabled={killing}>
          {killing ? '⚡ Killing…' : '💀 Kill Pod'}
        </button>
      </div>
      <div className="pods-grid">
        {pods.length === 0 && <span className="empty" style={{ padding: 8 }}>No pods found (K8s not available in local mode)</span>}
        {pods.map(p => (
          <div key={p.name} className="pod-chip">
            <div className={`pod-dot ${p.phase === 'Running' ? 'pod-dot-running' : 'pod-dot-other'}`} />
            <span>{p.name?.split('-').slice(-2).join('-')}</span>
            <span style={{ color: 'var(--muted)' }}>{p.phase}</span>
          </div>
        ))}
      </div>
      {lastKill && (
        <div style={{ padding: '0 12px 12px', fontSize: 11, color: 'var(--danger)', fontFamily: 'var(--mono)' }}>
          Last kill: {lastKill}
        </div>
      )}
    </div>
  );
}

// ── App ───────────────────────────────────────────────────────────────────
export default function App() {
  const [events, setEvents]   = useState<JobEvent[]>([]);
  const [archived, setArchived] = useState<ArchivedVideo[]>([]);
  const [archiving, setArchiving] = useState<Record<string, boolean>>({});
  const [tab, setTab]           = useState<'events' | 'archived'>('events');
  const [connected, setConnected] = useState(false);

  // SSE
  useEffect(() => {
    const es = new EventSource(`${API}/api/events`);
    es.onopen    = () => setConnected(true);
    es.onerror   = () => setConnected(false);
    es.onmessage = (e) => {
      const ev: JobEvent = JSON.parse(e.data);
      if (ev.type === 'connected') return;

      setEvents(prev => [...prev.slice(-199), ev]);

      if (ev.status === 'COMPLETED' || ev.status === 'FAILED') {
        setArchiving(prev => { const n = { ...prev }; delete n[ev.cameraId!]; return n; });
        if (ev.status === 'COMPLETED') {
          fetchArchived();
          setTab('archived');
        }
      }
    };
    return () => es.close();
  }, []);

  const fetchArchived = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/archived`);
      setArchived(await r.json());
    } catch {}
  }, []);

  useEffect(() => { fetchArchived(); }, [fetchArchived]);

  const handleArchive = async (cameraId: string) => {
    setArchiving(prev => ({ ...prev, [cameraId]: true }));
    try {
      await fetch(`${API}/api/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraId }),
      });
    } catch (err) {
      setArchiving(prev => { const n = { ...prev }; delete n[cameraId]; return n; });
    }
  };

  return (
    <div className="app">
      <header className="header">
        <span className="header-logo">🎥</span>
        <h1>AbsolvID — Video Archive Platform</h1>
        <span className={`badge ${connected ? 'badge-green' : 'badge-red'}`}>
          {connected ? '● Live' : '○ Disconnected'}
        </span>
      </header>

      <div className="main">
        <div className="left-col">
          <div>
            <h3>Live Streams</h3>
            <div className="stream-grid">
              {CAMERAS.map(cam => (
                <StreamCard
                  key={cam.id}
                  camera={cam}
                  archiving={!!archiving[cam.id]}
                  onArchive={handleArchive}
                />
              ))}
            </div>
          </div>

          <ChaosPanel onKill={() => {}} />
        </div>

        <div className="right-col">
          <div className="right-col-tabs">
            <div className={`tab ${tab === 'events' ? 'active' : ''}`} onClick={() => setTab('events')}>
              Pipeline Events {events.length > 0 && `(${events.length})`}
            </div>
            <div className={`tab ${tab === 'archived' ? 'active' : ''}`} onClick={() => setTab('archived')}>
              DB Results {archived.length > 0 && `(${archived.length})`}
            </div>
          </div>

          {tab === 'events'   && <EventFeed events={events} />}
          {tab === 'archived' && (
            <div style={{ flex: 1, overflow: 'auto', padding: 8 }}>
              <ArchivedTable videos={archived} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
