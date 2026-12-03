import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Camera, DEFAULT_CAMERAS, statusLabel, statusTone, jobProgress, isFinished,
  formatBytes, formatDuration, formatRelative, podShortName, liveUrl, archiveUrl,
} from './utils';

// ── types ─────────────────────────────────────────────────────────────────
interface Job {
  id: string;
  cameraId: string;
  status: string;
  step?: string;
  workerPod?: string;
  error?: string;
  startedAt: number;
  updatedAt: number;
}

interface ChaosEntry { podName: string; at: number; }

interface ArchivedVideo {
  id: string;
  job_id: string;
  camera_id: string;
  mp4_key: string;
  file_size_bytes: number | string;
  duration_seconds: number;
  created_at: string;
  worker_pod: string | null;
}

interface Pod {
  name: string;
  phase: string;
  ready: boolean;
  terminating: boolean;
  restarts: number;
  node: string;
}

interface JobRow {
  id: string; camera_id: string; status: string; worker_pod: string | null;
  error_message: string | null; created_at: string; updated_at: string;
}

interface Toast { id: number; tone: 'success' | 'danger' | 'info'; text: string; }

type StreamState = 'connecting' | 'live' | 'offline';
type LinkState = 'connecting' | 'live' | 'offline';

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  return body as T;
}

// ── icons ─────────────────────────────────────────────────────────────────
const Icon = {
  logo: () => (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="6" width="14" height="12" rx="3" stroke="currentColor" strokeWidth="2" />
      <path d="M16 10.5 22 7v10l-6-3.5" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="9" cy="12" r="2.2" fill="currentColor" />
    </svg>
  ),
  record: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="currentColor" /></svg>
  ),
  play: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
  ),
  download: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  close: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ),
  bolt: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7z" fill="currentColor" /></svg>
  ),
  server: () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4" width="18" height="7" rx="2" stroke="currentColor" strokeWidth="2" />
      <rect x="3" y="13" width="18" height="7" rx="2" stroke="currentColor" strokeWidth="2" />
    </svg>
  ),
};

// ── live video ────────────────────────────────────────────────────────────
function LiveVideo({ src, label }: { src: string; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<StreamState>('connecting');

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let hls: Hls | null = null;
    let retry: number | undefined;

    const start = () => {
      setState('connecting');
      if (Hls.isSupported()) {
        hls = new Hls({ liveSyncDurationCount: 2, maxBufferLength: 12, backBufferLength: 8 });
        hls.on(Hls.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          // stream not there yet or recorder restarting: tear down and try again
          hls?.destroy();
          hls = null;
          setState('offline');
          retry = window.setTimeout(start, 4000);
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src;
        video.play().catch(() => {});
      } else {
        setState('offline');
      }
    };

    const onPlaying = () => setState('live');
    const onWaiting = () => setState(s => (s === 'offline' ? s : 'connecting'));
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    start();

    return () => {
      window.clearTimeout(retry);
      hls?.destroy();
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
    };
  }, [src]);

  return (
    <div className="video-frame">
      <video ref={ref} muted playsInline aria-label={`Live feed: ${label}`} />
      <span className={`stream-badge stream-${state}`}>
        {state === 'live' && <><span className="pulse" aria-hidden="true" />Live</>}
        {state === 'connecting' && 'Connecting…'}
        {state === 'offline' && 'No signal — retrying'}
      </span>
    </div>
  );
}

// ── camera tile ───────────────────────────────────────────────────────────
function CameraTile({ camera, job, busy, onArchive }: {
  camera: Camera;
  job?: Job;
  busy: boolean;
  onArchive: (cameraId: string) => void;
}) {
  const active = job && !isFinished(job.status);
  return (
    <article className="tile" style={{ ['--cam' as string]: camera.color }}>
      <LiveVideo src={liveUrl(camera.id)} label={camera.label} />
      <div className="tile-body">
        <div className="tile-title">
          <span className="cam-dot" aria-hidden="true" />
          <div>
            <h3>{camera.label}</h3>
            <span className="muted mono">{camera.id}</span>
          </div>
        </div>
        <button
          className="btn btn-primary"
          onClick={() => onArchive(camera.id)}
          disabled={busy || Boolean(active)}
        >
          <Icon.record /> {active ? 'Archiving…' : 'Archive clip'}
        </button>
      </div>
      {job && (
        <div className={`tile-job tone-${statusTone(job.status)}`} aria-live="polite">
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100}
               aria-valuenow={Math.round(jobProgress(job.status) * 100)}>
            <span style={{ width: `${Math.max(4, jobProgress(job.status) * 100)}%` }} />
          </div>
          <span>{job.status === 'FAILED' ? job.error ?? 'Failed' : statusLabel(job.status)}</span>
        </div>
      )}
    </article>
  );
}

// ── activity ──────────────────────────────────────────────────────────────
function Activity({ jobs, chaos, cameras, now }: {
  jobs: Job[]; chaos: ChaosEntry[]; cameras: Map<string, Camera>; now: number;
}) {
  const items = useMemo(() => [
    ...jobs.map(j => ({ kind: 'job' as const, at: j.startedAt, job: j })),
    ...chaos.map(c => ({ kind: 'chaos' as const, at: c.at, chaos: c })),
  ].sort((a, b) => b.at - a.at).slice(0, 60), [jobs, chaos]);

  if (items.length === 0) {
    return (
      <div className="empty">
        <strong>No activity yet</strong>
        <span>Archive a clip from any camera. Each step of the job appears here as the worker reports it.</span>
      </div>
    );
  }

  return (
    <ol className="feed" aria-live="polite">
      {items.map(item => item.kind === 'chaos' ? (
        <li key={`chaos-${item.at}`} className="feed-item feed-chaos">
          <Icon.bolt />
          <div>
            <strong>Pod {podShortName(item.chaos.podName)} killed</strong>
            <span className="muted">Kubernetes is starting a replacement · {formatRelative(item.at, now)}</span>
          </div>
        </li>
      ) : (
        <li key={item.job.id} className="feed-item">
          <span className="cam-dot" style={{ ['--cam' as string]: cameras.get(item.job.cameraId)?.color }} aria-hidden="true" />
          <div className="feed-main">
            <div className="feed-row">
              <strong>{cameras.get(item.job.cameraId)?.label ?? item.job.cameraId}</strong>
              <span className={`chip tone-${statusTone(item.job.status)}`}>{statusLabel(item.job.status)}</span>
            </div>
            {!isFinished(item.job.status) && (
              <div className="progress progress-thin"><span style={{ width: `${Math.max(4, jobProgress(item.job.status) * 100)}%` }} /></div>
            )}
            <span className="muted">
              {item.job.error ? item.job.error : item.job.step}
              {item.job.workerPod && item.job.workerPod !== 'api-gateway' && <> · pod <span className="mono">{podShortName(item.job.workerPod)}</span></>}
              {' · '}{formatRelative(item.job.startedAt, now)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── archive ───────────────────────────────────────────────────────────────
function ArchiveList({ videos, cameras, now, onPlay }: {
  videos: ArchivedVideo[]; cameras: Map<string, Camera>; now: number; onPlay: (v: ArchivedVideo) => void;
}) {
  if (videos.length === 0) {
    return (
      <div className="empty">
        <strong>No clips archived</strong>
        <span>Saved clips are listed here with playback and download.</span>
      </div>
    );
  }
  return (
    <ul className="clips">
      {videos.map(v => {
        const cam = cameras.get(v.camera_id);
        return (
          <li key={v.id} className="clip">
            <span className="cam-dot" style={{ ['--cam' as string]: cam?.color }} aria-hidden="true" />
            <div className="clip-main">
              <strong>{cam?.label ?? v.camera_id}</strong>
              <span className="muted">
                {formatDuration(v.duration_seconds)} · {formatBytes(Number(v.file_size_bytes))} · {formatRelative(v.created_at, now)}
                {v.worker_pod && <> · pod <span className="mono">{podShortName(v.worker_pod)}</span></>}
              </span>
            </div>
            <div className="clip-actions">
              <button className="btn btn-icon" onClick={() => onPlay(v)} aria-label={`Play clip from ${cam?.label ?? v.camera_id}`}>
                <Icon.play />
              </button>
              <a className="btn btn-icon" href={archiveUrl(v.mp4_key)} download aria-label="Download clip">
                <Icon.download />
              </a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ── resilience ────────────────────────────────────────────────────────────
function Resilience({ pods, available, onKill, killing }: {
  pods: Pod[]; available: boolean; onKill: () => void; killing: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const ready = pods.filter(p => p.ready && !p.terminating).length;

  return (
    <section className="panel" aria-labelledby="resilience-title">
      <header className="panel-head">
        <div>
          <h2 id="resilience-title">Archive workers</h2>
          <p className="muted">Two replicas on separate nodes. Kill one to watch the other take over.</p>
        </div>
        <span className={`chip ${ready >= 2 ? 'tone-success' : ready === 1 ? 'tone-progress' : 'tone-danger'}`}>
          {ready} ready
        </span>
      </header>

      {!available ? (
        <p className="muted pad">Pod status is unavailable outside Kubernetes.</p>
      ) : (
        <ul className="pods">
          {pods.map(p => {
            const state = p.terminating ? 'Stopping' : p.ready ? 'Ready' : p.phase === 'Running' ? 'Starting' : p.phase;
            const tone = p.terminating ? 'danger' : p.ready ? 'success' : 'progress';
            return (
              <li key={p.name} className="pod">
                <Icon.server />
                <span className="mono">{podShortName(p.name)}</span>
                <span className="muted">{p.node?.replace('absolvid-', '')}</span>
                {p.restarts > 0 && <span className="muted">{p.restarts} restarts</span>}
                <span className={`chip tone-${tone}`}>{state}</span>
              </li>
            );
          })}
          {pods.length === 0 && <li className="muted pad">No worker pods found.</li>}
        </ul>
      )}

      <div className="panel-foot">
        {confirming ? (
          <>
            <span className="muted">Delete a random running worker pod?</span>
            <div className="row">
              <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
              <button className="btn btn-danger" disabled={killing}
                      onClick={() => { setConfirming(false); onKill(); }}>
                <Icon.bolt /> Kill pod
              </button>
            </div>
          </>
        ) : (
          <button className="btn btn-danger-outline" onClick={() => setConfirming(true)} disabled={!available || killing || ready === 0}>
            <Icon.bolt /> {killing ? 'Killing…' : 'Simulate a pod failure'}
          </button>
        )}
      </div>
    </section>
  );
}

// ── player ────────────────────────────────────────────────────────────────
function Player({ video, camera, onClose }: { video: ArchivedVideo | null; camera?: Camera; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (video && !d.open) d.showModal();
    if (!video && d.open) d.close();
  }, [video]);

  return (
    <dialog ref={ref} className="player" onClose={onClose} aria-labelledby="player-title">
      {video && (
        <>
          <header className="player-head">
            <div>
              <h2 id="player-title">{camera?.label ?? video.camera_id}</h2>
              <span className="muted">{new Date(video.created_at).toLocaleString()} · {formatDuration(video.duration_seconds)}</span>
            </div>
            <div className="row">
              <a className="btn" href={archiveUrl(video.mp4_key)} download><Icon.download /> Download</a>
              <button className="btn btn-icon" onClick={onClose} aria-label="Close player"><Icon.close /></button>
            </div>
          </header>
          <video src={archiveUrl(video.mp4_key)} controls autoPlay playsInline />
        </>
      )}
    </dialog>
  );
}

// ── app ───────────────────────────────────────────────────────────────────
export default function App() {
  const [cameras, setCameras]   = useState<Camera[]>(DEFAULT_CAMERAS);
  const [jobs, setJobs]         = useState<Record<string, Job>>({});
  const [chaos, setChaos]       = useState<ChaosEntry[]>([]);
  const [archive, setArchive]   = useState<ArchivedVideo[]>([]);
  const [pods, setPods]         = useState<Pod[]>([]);
  const [k8s, setK8s]           = useState(true);
  const [link, setLink]         = useState<LinkState>('connecting');
  const [tab, setTab]           = useState<'activity' | 'archive'>('activity');
  const [toasts, setToasts]     = useState<Toast[]>([]);
  const [requesting, setRequesting] = useState<Record<string, boolean>>({});
  const [killing, setKilling]   = useState(false);
  const [playing, setPlaying]   = useState<ArchivedVideo | null>(null);
  const [now, setNow]           = useState(Date.now());

  const cameraMap = useMemo(() => new Map(cameras.map(c => [c.id, c])), [cameras]);

  const toast = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t.slice(-3), { id, tone, text }]);
    window.setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 5000);
  }, []);

  const loadArchive = useCallback(async () => {
    try { setArchive(await getJson<ArchivedVideo[]>('/api/archived')); } catch { /* shown as empty */ }
  }, []);

  const loadPods = useCallback(async () => {
    try {
      const d = await getJson<{ pods: Pod[]; k8sAvailable: boolean }>('/api/pods');
      setPods(d.pods);
      setK8s(d.k8sAvailable);
    } catch { /* keep the last known state */ }
  }, []);

  // initial data
  useEffect(() => {
    getJson<Camera[]>('/api/streams').then(setCameras).catch(() => {});
    getJson<JobRow[]>('/api/jobs').then(rows => {
      setJobs(prev => {
        const next = { ...prev };
        for (const r of rows) {
          next[r.id] ??= {
            id: r.id, cameraId: r.camera_id, status: r.status,
            workerPod: r.worker_pod ?? undefined, error: r.error_message ?? undefined,
            startedAt: new Date(r.created_at).getTime(), updatedAt: new Date(r.updated_at).getTime(),
          };
        }
        return next;
      });
    }).catch(() => {});
    loadArchive();
    loadPods();
    const podTimer = window.setInterval(loadPods, 3000);
    const clock = window.setInterval(() => setNow(Date.now()), 15000);
    return () => { window.clearInterval(podTimer); window.clearInterval(clock); };
  }, [loadArchive, loadPods]);

  // live updates (EventSource reconnects on its own)
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onopen = () => setLink('live');
    es.onerror = () => setLink(es.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
    es.onmessage = (msg) => {
      const ev = JSON.parse(msg.data);
      if (ev.type === 'ChaosEvent') {
        setChaos(c => [...c.slice(-19), { podName: ev.podName, at: ev.timestamp }]);
        loadPods();
        return;
      }
      if (ev.type !== 'JobUpdate') return;
      setJobs(prev => {
        const old = prev[ev.jobId];
        return {
          ...prev,
          [ev.jobId]: {
            id: ev.jobId, cameraId: ev.cameraId, status: ev.status, step: ev.step,
            workerPod: ev.workerPod !== 'api-gateway' ? ev.workerPod : old?.workerPod,
            error: ev.error, startedAt: old?.startedAt ?? ev.timestamp, updatedAt: ev.timestamp,
          },
        };
      });
      if (ev.status === 'COMPLETED') loadArchive();
    };
    return () => es.close();
  }, [loadArchive, loadPods]);

  // toast when a job finishes
  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const j of Object.values(jobs)) {
      if (!isFinished(j.status) || announced.current.has(j.id)) continue;
      announced.current.add(j.id);
      if (j.updatedAt < Date.now() - 10_000) continue;   // history loaded on page open
      const label = cameraMap.get(j.cameraId)?.label ?? j.cameraId;
      if (j.status === 'COMPLETED') toast('success', `Clip from ${label} saved to the archive`);
      else toast('danger', `Archiving ${label} failed: ${j.error ?? 'unknown error'}`);
    }
  }, [jobs, cameraMap, toast]);

  const jobList = useMemo(() => Object.values(jobs), [jobs]);
  const latestByCamera = useMemo(() => {
    const m = new Map<string, Job>();
    for (const j of jobList) {
      const cur = m.get(j.cameraId);
      if (!cur || j.startedAt > cur.startedAt) m.set(j.cameraId, j);
    }
    return m;
  }, [jobList]);

  const archiveClip = async (cameraId: string) => {
    setRequesting(r => ({ ...r, [cameraId]: true }));
    try {
      await getJson('/api/archive', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cameraId }),
      });
    } catch (err) {
      toast('danger', `Could not queue the archive: ${(err as Error).message}`);
    } finally {
      setRequesting(r => ({ ...r, [cameraId]: false }));
    }
  };

  const killPod = async () => {
    setKilling(true);
    try {
      const d = await getJson<{ killed: string }>('/api/chaos/kill-pod', { method: 'POST' });
      toast('info', `Pod ${podShortName(d.killed)} deleted. Kubernetes is replacing it.`);
      loadPods();
    } catch (err) {
      toast('danger', `Pod failure simulation failed: ${(err as Error).message}`);
    } finally {
      setKilling(false);
    }
  };

  const readyWorkers = pods.filter(p => p.ready && !p.terminating).length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><Icon.logo /></span>
          <div>
            <h1>AbsolvID</h1>
            <span className="muted">Video archive</span>
          </div>
        </div>
        <div className="status-strip">
          <span className={`status status-${link}`}>
            <span className="status-dot" aria-hidden="true" />
            {link === 'live' ? 'Live updates' : link === 'connecting' ? 'Reconnecting…' : 'Offline'}
          </span>
          {k8s && (
            <span className={`status ${readyWorkers >= 2 ? 'status-live' : 'status-connecting'}`}>
              <span className="status-dot" aria-hidden="true" />
              {readyWorkers}/{pods.filter(p => !p.terminating).length || 2} workers ready
            </span>
          )}
        </div>
      </header>

      <main className="layout">
        <div className="col-main">
          <section aria-labelledby="cameras-title">
            <div className="section-head">
              <h2 id="cameras-title">Cameras</h2>
              <span className="muted">Archiving saves the last minute of footage</span>
            </div>
            <div className="tiles">
              {cameras.map(cam => (
                <CameraTile
                  key={cam.id}
                  camera={cam}
                  job={latestByCamera.get(cam.id)}
                  busy={Boolean(requesting[cam.id])}
                  onArchive={archiveClip}
                />
              ))}
            </div>
          </section>

          <Resilience pods={pods} available={k8s} onKill={killPod} killing={killing} />
        </div>

        <aside className="panel side" aria-label="Activity and archive">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'activity'} className={tab === 'activity' ? 'active' : ''}
                    onClick={() => setTab('activity')}>
              Activity
            </button>
            <button role="tab" aria-selected={tab === 'archive'} className={tab === 'archive' ? 'active' : ''}
                    onClick={() => setTab('archive')}>
              Archive {archive.length > 0 && <span className="count">{archive.length}</span>}
            </button>
          </div>
          <div className="side-body" role="tabpanel">
            {tab === 'activity'
              ? <Activity jobs={jobList} chaos={chaos} cameras={cameraMap} now={now} />
              : <ArchiveList videos={archive} cameras={cameraMap} now={now} onPlay={setPlaying} />}
          </div>
        </aside>
      </main>

      <Player video={playing} camera={playing ? cameraMap.get(playing.camera_id) : undefined} onClose={() => setPlaying(null)} />

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map(t => <div key={t.id} className={`toast toast-${t.tone}`}>{t.text}</div>)}
      </div>
    </div>
  );
}
