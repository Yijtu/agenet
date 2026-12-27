import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useAuthSession } from '../../core/authStore.ts';
import { useI18n } from '../../core/i18n.ts';
import type { FieldNoteDriftPoint } from '../../core/types.ts';
import DriftSparkline from '../DriftSparkline.tsx';
import { Activity, RotateCcw } from '../Icons.tsx';

interface ApiDriftSummary {
  level: 'GREEN' | 'AMBER' | 'RED';
  driftScore: number;
  alignmentScore: number;
  recap: string;
  turn: number;
}

interface ApiRoom {
  id: string;
  topology: string;
  goalId?: string;
  maxTurns: number;
  turnCount: number;
  status: 'open' | 'paused' | 'closed';
  createdAt: string;
  latestDrift?: ApiDriftSummary | null;
}

interface ApiDriftEvent {
  turn: number;
  alignmentScore: number;
  level: 'GREEN' | 'AMBER' | 'RED';
  recap: string;
}

type RoomAction = 'resume' | 'steer' | 'stop';

function toDriftPoint(ev: ApiDriftEvent): FieldNoteDriftPoint {
  return {
    turn: ev.turn,
    alignmentPct: Math.round(Math.max(0, Math.min(1, ev.alignmentScore)) * 100),
    level: ev.level === 'RED' || ev.level === 'AMBER' ? ev.level : 'GREEN',
    recap: ev.recap,
  };
}

export default function DriftInstrument() {
  const { lang } = useI18n();
  const auth = useAuthSession();

  const [rooms, setRooms] = useState<ApiRoom[]>([]);
  const [seriesByRoom, setSeriesByRoom] = useState<Record<string, FieldNoteDriftPoint[]>>({});
  const [loading, setLoading] = useState(false);
  const [busyRoomId, setBusyRoomId] = useState<string | null>(null);
  const [steerRoomId, setSteerRoomId] = useState<string | null>(null);
  const [steerNote, setSteerNote] = useState('');
  const [feedback, setFeedback] = useState<{ roomId: string; tone: 'ok' | 'err'; text: string } | null>(null);

  const loadRoomDrift = useCallback(async (roomId: string): Promise<FieldNoteDriftPoint[]> => {
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/drift`, {
        credentials: 'same-origin',
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { events?: ApiDriftEvent[] };
      return Array.isArray(data.events) ? data.events.map(toDriftPoint) : [];
    } catch {
      return [];
    }
  }, []);

  const loadRooms = useCallback(async () => {
    if (!auth.authenticated) {
      setRooms([]);
      setSeriesByRoom({});
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/rooms', { credentials: 'same-origin' });
      if (!res.ok) {
        setRooms([]);
        setSeriesByRoom({});
        return;
      }
      const data = (await res.json()) as { rooms?: ApiRoom[] };
      const active = (Array.isArray(data.rooms) ? data.rooms : []).filter(
        (r) => r.status === 'open' || r.status === 'paused',
      );
      setRooms(active);
      const entries = await Promise.all(
        active.map(async (r) => [r.id, await loadRoomDrift(r.id)] as const),
      );
      setSeriesByRoom(Object.fromEntries(entries));
    } catch {
      setRooms([]);
      setSeriesByRoom({});
    } finally {
      setLoading(false);
    }
  }, [auth.authenticated, loadRoomDrift]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  async function sendAction(roomId: string, action: RoomAction, note?: string): Promise<void> {
    setBusyRoomId(roomId);
    setFeedback(null);
    try {
      const res = await fetch('/api/im/room-action', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(note ? { roomId, action, note } : { roomId, action }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: { message?: string };
      };
      if (!res.ok || !data.ok) {
        setFeedback({
          roomId,
          tone: 'err',
          text: data.error?.message || `HTTP ${res.status}`,
        });
        return;
      }
      if (action === 'steer') {
        setSteerRoomId(null);
        setSteerNote('');
      }
      setFeedback({
        roomId,
        tone: 'ok',
        text:
          lang === 'zh'
            ? action === 'resume'
              ? '已继续放行并刷新轨迹'
              : action === 'steer'
                ? '已注入一句话纠偏并刷新轨迹'
                : '已触发紧急熔断并释放租约'
            : action === 'resume'
              ? 'Resumed room and refreshed trajectory'
              : action === 'steer'
                ? 'Injected steer anchor and refreshed trajectory'
                : 'Stopped room and released active leases',
      });
      await loadRooms();
    } catch (err) {
      setFeedback({
        roomId,
        tone: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyRoomId(null);
    }
  }

  function handleSteerSubmit(e: FormEvent, roomId: string): void {
    e.preventDefault();
    const cleaned = steerNote.trim();
    if (!cleaned) return;
    void sendAction(roomId, 'steer', cleaned);
  }

  return (
    <section
      id="drift-instrument"
      className="panel drift-instrument-panel"
      aria-label={lang === 'zh' ? '偏航轨迹飞行仪表' : 'Drift trajectory instrument'}
    >
      <div className="panel-head console-panel-head">
        <div>
          <h2>
            {lang === 'zh'
              ? '偏航轨迹仪表盘（Drift Flight Instrument）'
              : 'Drift Flight Instrument'}
          </h2>
          <p className="console-panel-hint">
            {lang === 'zh'
              ? '仅展示活跃协作房间的真实偏航采样；自动折叠连续绿灯轮次，聚焦拐点与人工介入。'
              : 'Live alignment trajectories for active rooms only; consecutive GREEN turns fold silently.'}
          </p>
        </div>
        <div className="drift-head-actions">
          <span className="mono-label tnum">
            <Activity size={12} /> {rooms.length} {lang === 'zh' ? '活跃房间' : 'ACTIVE'}
          </span>
          {auth.authenticated ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={loading}
              onClick={() => void loadRooms()}
            >
              <RotateCcw size={12} />
              <span>{lang === 'zh' ? '刷新' : 'Refresh'}</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="drift-instrument-body">
        {!auth.authenticated ? (
          <div className="drift-empty-state">
            <p className="drift-empty-title">
              {lang === 'zh'
                ? '登录后查看你参与的活跃房间偏航轨迹'
                : 'Sign in to inspect drift trajectories for your active rooms'}
            </p>
            <p className="mono drift-empty-sub">
              {lang === 'zh'
                ? '// 严格遵循隐私边界：不展示任何虚拟或他人房间数据'
                : '// Strict privacy boundary: zero synthetic or third-party rooms shown'}
            </p>
          </div>
        ) : loading && rooms.length === 0 ? (
          <p className="drift-empty-sub mono">
            {lang === 'zh' ? '// 正在读取活跃协作房间…' : '// Loading active rooms…'}
          </p>
        ) : rooms.length === 0 ? (
          <div className="drift-empty-state">
            <p className="drift-empty-title">
              {lang === 'zh' ? '当前无活跃协作房间' : 'No active collaboration rooms'}
            </p>
            <p className="mono drift-empty-sub">
              {lang === 'zh'
                ? '// 当你的 Agent 开启房间协作后，实时对齐率曲线与纠偏控件将在此呈现。'
                : '// Live alignment curves and intervention controls appear once your agents open a room.'}
            </p>
          </div>
        ) : (
          <div className="drift-room-grid">
            {rooms.map((room) => {
              const series = seriesByRoom[room.id] ?? [];
              const lastPoint = series[series.length - 1];
              const latestPct = lastPoint
                ? lastPoint.alignmentPct
                : room.latestDrift
                  ? Math.round(Math.max(0, Math.min(1, room.latestDrift.alignmentScore)) * 100)
                  : null;
              const latestLevel = lastPoint?.level ?? room.latestDrift?.level ?? 'GREEN';
              const isBusy = busyRoomId === room.id;
              const isSteering = steerRoomId === room.id;
              const roomFeedback = feedback?.roomId === room.id ? feedback : null;

              return (
                <article key={room.id} className="drift-room-card">
                  <header className="drift-room-head">
                    <div className="drift-room-id-wrap">
                      <span
                        className={`status-dot ${
                          latestLevel === 'RED'
                            ? 'is-red'
                            : latestLevel === 'AMBER'
                              ? 'is-amber'
                              : room.status === 'paused'
                                ? 'is-faint'
                                : 'is-green is-live'
                        }`}
                      />
                      <code className="drift-room-id mono">{room.id}</code>
                      <span className="badge badge-neutral mono">{room.topology}</span>
                      <span
                        className={`badge mono ${
                          room.status === 'paused' ? 'badge-amber' : 'badge-green'
                        }`}
                      >
                        {room.status}
                      </span>
                    </div>

                    <div className="drift-room-metrics mono tnum">
                      <span>
                        {room.turnCount}/{room.maxTurns} {lang === 'zh' ? '轮' : 'turns'}
                      </span>
                      <strong
                        className={`drift-align-readout is-${latestLevel.toLowerCase()}`}
                      >
                        {latestPct !== null ? `${latestPct}%` : '—'}
                      </strong>
                    </div>
                  </header>

                  <DriftSparkline points={series} lang={lang} />

                  <div className="drift-room-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={isBusy}
                      onClick={() => void sendAction(room.id, 'resume')}
                    >
                      {lang === 'zh' ? '继续放行' : 'Resume'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={isBusy}
                      aria-expanded={isSteering}
                      onClick={() => {
                        setSteerRoomId((cur) => (cur === room.id ? null : room.id));
                        setSteerNote('');
                      }}
                    >
                      {lang === 'zh' ? '注入一句话纠偏' : 'Inject Steer'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm drift-stop-btn"
                      disabled={isBusy}
                      onClick={() => void sendAction(room.id, 'stop')}
                    >
                      {lang === 'zh' ? '紧急熔断' : 'Emergency Stop'}
                    </button>
                  </div>

                  {isSteering ? (
                    <form
                      className="drift-steer-form"
                      onSubmit={(e) => handleSteerSubmit(e, room.id)}
                    >
                      <input
                        type="text"
                        className="input drift-steer-input"
                        maxLength={200}
                        required
                        value={steerNote}
                        onChange={(e) => setSteerNote(e.target.value)}
                        placeholder={
                          lang === 'zh'
                            ? '输入一句话纠偏锚点（以 observer CLARIFY 注入房间）'
                            : 'Enter one-line steer anchor (posted as observer CLARIFY)'
                        }
                        aria-label={lang === 'zh' ? '纠偏指令' : 'Steer anchor'}
                      />
                      <button
                        type="submit"
                        className="btn btn-sm btn-accent"
                        disabled={isBusy || !steerNote.trim()}
                      >
                        {lang === 'zh' ? '发送' : 'Send'}
                      </button>
                    </form>
                  ) : null}

                  {roomFeedback ? (
                    <p
                      className={`device-feedback mono is-${roomFeedback.tone}`}
                      role="status"
                    >
                      {roomFeedback.text}
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
