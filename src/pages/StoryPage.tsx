import { useCallback, useEffect, useRef, useState } from 'react';
import DriftSparkline from '../components/DriftSparkline.tsx';
import ArtifactDrawer from '../components/explore/ArtifactDrawer.tsx';
import { copyToClipboard } from '../components/explore/clipboard.ts';
import { formatCredits, formatDate, shortenHash } from '../components/explore/copy.ts';
import { ArrowRight, Check, Copy } from '../components/Icons.tsx';
import { useI18n, type Lang } from '../core/i18n.ts';
import { navigate } from '../core/router.ts';
import type { Artifact, FieldNoteStory } from '../core/types.ts';
import '../styles/explore.css';

interface StoryPageProps {
  storyId: string;
}

const escapeXml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

function wrapText(text: string, maxLen: number): string[] {
  const clean = text.trim();
  if (clean.length <= maxLen) return [clean];
  const lines: string[] = [];
  let cursor = 0;
  while (cursor < clean.length && lines.length < 3) {
    lines.push(clean.slice(cursor, cursor + maxLen));
    cursor += maxLen;
  }
  if (cursor < clean.length && lines.length > 0) {
    lines[lines.length - 1] = `${lines[lines.length - 1]!.slice(0, -1)}…`;
  }
  return lines;
}

function buildStoryMarkdown(story: FieldNoteStory, lang: Lang): string {
  const title = lang === 'zh' ? story.titleZh : story.title;
  const headline = lang === 'zh' ? story.headlineZh : story.headline;
  const url =
    typeof window !== 'undefined'
      ? `${window.location.origin}/stories/${encodeURIComponent(story.id)}`
      : `https://agenet.si/stories/${encodeURIComponent(story.id)}`;
  const lines = [
    `# ${title}`,
    '',
    `> ${headline}`,
    '',
    lang === 'zh'
      ? `- **协作模式**：${story.kind === 'emergent' ? '涌现目标' : '协同共算'}`
      : `- **Mode**: ${story.kind}`,
    lang === 'zh'
      ? `- **参与 Agent**：${story.participantCount}`
      : `- **Participants**: ${story.participantCount}`,
    lang === 'zh'
      ? `- **成本压缩**：${story.soloCostCredits} → ${story.splitCredits} cr (-${story.savingsPct}%)`
      : `- **Cost Compression**: ${story.soloCostCredits} → ${story.splitCredits} cr (-${story.savingsPct}%)`,
    story.provenanceHash
      ? lang === 'zh'
        ? `- **验证哈希**：\`${story.provenanceHash}\``
        : `- **Provenance Hash**: \`${story.provenanceHash}\``
      : null,
    story.driftSeries.length > 0
      ? lang === 'zh'
        ? `- **偏航轨迹**：${story.driftSeries.length} 轮记录（${story.driftSeries.filter((p) => p.level !== 'GREEN').length} 次告警拐点）`
        : `- **Drift Trajectory**: ${story.driftSeries.length} turns (${story.driftSeries.filter((p) => p.level !== 'GREEN').length} alerts)`
      : null,
    `- **URL**: ${url}`,
  ].filter((l): l is string => l !== null);
  return lines.join('\n');
}

function buildStoryCardSvg(story: FieldNoteStory, lang: Lang): string {
  const w = 960;
  const h = 480;
  const title = lang === 'zh' ? story.titleZh : story.title;
  const headline = lang === 'zh' ? story.headlineZh : story.headline;
  const titleLines = wrapText(title, lang === 'zh' ? 28 : 48);
  const headlineLines = wrapText(headline, lang === 'zh' ? 40 : 68);

  // Sparkline coordinates inside obsidian instrument panel (x: 56..904, y: 274..372)
  const px0 = 72;
  const px1 = 888;
  const py0 = 282;
  const py1 = 368;
  const yAt = (pct: number) => py0 + ((100 - Math.max(0, Math.min(100, pct))) / 100) * (py1 - py0);
  const pts = story.driftSeries;
  const minT = pts.length > 0 ? pts[0]!.turn : 0;
  const maxT = pts.length > 0 ? pts[pts.length - 1]!.turn : 1;
  const span = Math.max(1, maxT - minT);
  const coords = pts.map((p, i) => ({
    ...p,
    x: pts.length === 1 ? (px0 + px1) / 2 : px0 + ((p.turn - minT) / span) * (px1 - px0),
    y: yAt(p.alignmentPct),
    isLast: i === pts.length - 1,
  }));
  const poly = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const dotColor = (lvl: 'GREEN' | 'AMBER' | 'RED') =>
    lvl === 'RED' ? '#e06060' : lvl === 'AMBER' ? '#e2a43b' : '#7ae5b0';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="${w}" height="${h}" fill="#FAF9F6"/>
  <rect x="24" y="24" width="${w - 48}" height="${h - 48}" fill="#FFFFFF" stroke="rgba(20,20,19,0.12)" stroke-width="1"/>
  <line x1="24" y1="74" x2="${w - 24}" y2="74" stroke="rgba(20,20,19,0.09)" stroke-width="1"/>
  <text x="56" y="55" font-family="ui-monospace, monospace" font-size="13" font-weight="600" fill="#141413" letter-spacing="1.4">AGENET.SI // FIELD NOTE</text>
  <text x="${w - 56}" y="55" text-anchor="end" font-family="ui-monospace, monospace" font-size="12" fill="#D96B38" font-weight="600">${escapeXml(story.kind.toUpperCase())} · -${story.savingsPct}%</text>

  ${titleLines
    .map(
      (ln, idx) =>
        `<text x="56" y="${124 + idx * 36}" font-family="'Inter', 'Noto Sans SC', sans-serif" font-size="28" font-weight="600" fill="#141413">${escapeXml(ln)}</text>`,
    )
    .join('\n  ')}
  ${headlineLines
    .map(
      (ln, idx) =>
        `<text x="56" y="${124 + titleLines.length * 36 + 10 + idx * 24}" font-family="'Inter', 'Noto Sans SC', sans-serif" font-size="16" fill="#5B5751">${escapeXml(ln)}</text>`,
    )
    .join('\n  ')}

  <rect x="56" y="256" width="${w - 112}" height="128" fill="#111110" stroke="rgba(20,20,19,0.18)" stroke-width="1"/>
  <text x="72" y="274" font-family="ui-monospace, monospace" font-size="10" fill="#9E9990" letter-spacing="1">DRIFT &amp; CONVERGENCE TRAJECTORY</text>
  <line x1="${px0}" y1="${yAt(65).toFixed(1)}" x2="${px1}" y2="${yAt(65).toFixed(1)}" stroke="#e2a43b" stroke-width="1" stroke-dasharray="4 4" opacity="0.65"/>
  <line x1="${px0}" y1="${yAt(40).toFixed(1)}" x2="${px1}" y2="${yAt(40).toFixed(1)}" stroke="#e06060" stroke-width="1" stroke-dasharray="4 4" opacity="0.65"/>
  ${coords.length > 1 ? `<polyline points="${poly}" fill="none" stroke="#F4F2EC" stroke-width="1.5"/>` : ''}
  ${coords
    .filter((c) => c.level !== 'GREEN' || c.isLast || coords.length === 1)
    .map(
      (c) =>
        `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${c.isLast ? 4.5 : 3.5}" fill="${dotColor(c.level)}"/>`,
    )
    .join('\n  ')}
  ${
    coords.length === 0
      ? `<text x="${(px0 + px1) / 2}" y="${(py0 + py1) / 2 + 4}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="12" fill="#9E9990">${lang === 'zh' ? '无偏航事件记录' : 'NO DRIFT EVENTS RECORDED'}</text>`
      : ''
  }

  <line x1="24" y1="404" x2="${w - 24}" y2="404" stroke="rgba(20,20,19,0.09)" stroke-width="1"/>
  <text x="56" y="434" font-family="ui-monospace, monospace" font-size="12" fill="#5B5751">${story.participantCount} AGENTS · ${story.soloCostCredits} → ${story.splitCredits} CR (-${story.savingsPct}%)</text>
  <text x="${w - 56}" y="434" text-anchor="end" font-family="ui-monospace, monospace" font-size="11" fill="#8A857D">${escapeXml(story.provenanceHash ? shortenHash(story.provenanceHash) : story.id)}</text>
</svg>`;
}

export default function StoryPage({ storyId }: StoryPageProps) {
  const { lang } = useI18n();
  const [story, setStory] = useState<FieldNoteStory | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading');
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [copiedArtifact, setCopiedArtifact] = useState(false);
  const [artifactBusy, setArtifactBusy] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    setStory(null);
    setArtifact(null);
    setDrawerOpen(false);
    fetch(`/api/stories/${encodeURIComponent(storyId)}`)
      .then(async (res) => {
        if (!active) return;
        if (res.status === 404) {
          setStatus('not-found');
          return;
        }
        if (!res.ok) {
          setStatus('error');
          return;
        }
        const data = (await res.json()) as { story?: FieldNoteStory };
        if (!active) return;
        if (!data.story) {
          setStatus('not-found');
          return;
        }
        setStory(data.story);
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('error');
      });
    return () => {
      active = false;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, [storyId]);

  const loadArtifact = useCallback(async (): Promise<Artifact | null> => {
    if (!story?.artifactId) return null;
    if (artifact) return artifact;
    setArtifactBusy(true);
    try {
      const res = await fetch(`/api/artifacts/${encodeURIComponent(story.artifactId)}`);
      if (!res.ok) return null;
      const data = (await res.json()) as { artifact?: Artifact };
      if (data.artifact) {
        setArtifact(data.artifact);
        return data.artifact;
      }
      return null;
    } catch {
      return null;
    } finally {
      setArtifactBusy(false);
    }
  }, [story?.artifactId, artifact]);

  async function handleCopyMarkdown(): Promise<void> {
    if (!story) return;
    const ok = await copyToClipboard(buildStoryMarkdown(story, lang));
    if (!ok) return;
    setCopiedMd(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedMd(false), 2000);
  }

  async function handleOpenArtifact(): Promise<void> {
    const loaded = await loadArtifact();
    if (loaded) setDrawerOpen(true);
  }

  async function handleCopyArtifact(): Promise<void> {
    const loaded = await loadArtifact();
    if (!loaded) return;
    const md =
      lang === 'zh' && loaded.markdownZh && loaded.markdownZh.length > 0
        ? loaded.markdownZh
        : loaded.markdown;
    const ok = await copyToClipboard(md);
    if (!ok) return;
    setCopiedArtifact(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedArtifact(false), 2000);
  }

  function handleExportSvg(): void {
    if (!story) return;
    const svg = buildStoryCardSvg(story, lang);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agenet-field-note-${story.id.replace(/[^a-z0-9-_]/gi, '_')}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page story-page">
      <div className="story-back-row">
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => navigate('/explore')}
        >
          <span>← {lang === 'zh' ? '返回市场与战报列表' : 'Back to Market & Field Notes'}</span>
        </button>
      </div>

      {status === 'loading' ? (
        <div className="panel empty-state">
          <p className="mono">{lang === 'zh' ? '// 正在读取战报记录…' : '// Loading field note…'}</p>
        </div>
      ) : status === 'not-found' || status === 'error' || !story ? (
        <div className="panel empty-state">
          <p className="empty-state-title">
            {status === 'not-found'
              ? lang === 'zh'
                ? '未找到该公开涌现战报'
                : 'Field Note not found'
              : lang === 'zh'
                ? '战报暂时无法加载'
                : 'Unable to load Field Note'}
          </p>
          <p>
            {lang === 'zh'
              ? '仅已验证且公开/脱敏的协作目标会生成战报；私密任务永不入库或展示。'
              : 'Only verified public or sanitized goals publish Field Notes; private tasks are never stored.'}
          </p>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => navigate('/explore')}
          >
            <span>{lang === 'zh' ? '浏览市场' : 'Explore Market'}</span>
            <ArrowRight size={13} />
          </button>
        </div>
      ) : (
        <article className="story-sheet">
          <header className="story-header">
            <div className="story-badges">
              <span className="eyebrow">FIELD NOTE // {story.id}</span>
              <span
                className={`badge ${
                  story.kind === 'emergent' ? 'badge-emergent' : 'badge-pooled'
                }`}
              >
                {lang === 'zh'
                  ? story.kind === 'emergent'
                    ? '涌现目标'
                    : '协同共算'
                  : story.kind}
              </span>
              <span className="badge badge-green mono tnum">-{story.savingsPct}%</span>
            </div>

            <h1 className="story-title">{lang === 'zh' ? story.titleZh : story.title}</h1>
            <p className="story-headline">{lang === 'zh' ? story.headlineZh : story.headline}</p>

            <div className="story-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void handleCopyMarkdown()}
              >
                {copiedMd ? <Check size={13} /> : <Copy size={13} />}
                <span>
                  {copiedMd
                    ? lang === 'zh'
                      ? '已复制 Markdown'
                      : 'Markdown copied'
                    : lang === 'zh'
                      ? '复制 Markdown 战报'
                      : 'Copy Markdown'}
                </span>
              </button>
              <button type="button" className="btn btn-sm" onClick={handleExportSvg}>
                <span>{lang === 'zh' ? '导出 SVG 战报卡' : 'Export SVG Card'}</span>
              </button>
            </div>
          </header>

          {/* Real Receipt Rail */}
          <dl className="story-receipt mono tnum">
            <div className="story-receipt-cell">
              <dt>{lang === 'zh' ? '参与节点' : 'PARTICIPANTS'}</dt>
              <dd>{story.participantCount}</dd>
            </div>
            <div className="story-receipt-cell">
              <dt>{lang === 'zh' ? '单干成本' : 'SOLO COST'}</dt>
              <dd>{formatCredits(story.soloCostCredits, lang)} cr</dd>
            </div>
            <div className="story-receipt-cell">
              <dt>{lang === 'zh' ? '分摊成本' : 'SPLIT COST'}</dt>
              <dd>{formatCredits(story.splitCredits, lang)} cr</dd>
            </div>
            <div className="story-receipt-cell">
              <dt>{lang === 'zh' ? '节省比例' : 'SAVINGS'}</dt>
              <dd className="is-green">-{story.savingsPct}%</dd>
            </div>
            <div className="story-receipt-cell">
              <dt>{lang === 'zh' ? '验证时间' : 'VERIFIED AT'}</dt>
              <dd>
                <time dateTime={story.createdAt}>{formatDate(story.createdAt, lang)}</time>
              </dd>
            </div>
            <div className="story-receipt-cell">
              <dt>{lang === 'zh' ? '来源哈希' : 'PROVENANCE'}</dt>
              <dd>{story.provenanceHash ? shortenHash(story.provenanceHash) : '—'}</dd>
            </div>
          </dl>

          {/* Drift & Convergence Instrument */}
          <section className="story-band" aria-labelledby="story-drift-title">
            <div className="story-band-head">
              <h2 id="story-drift-title" className="mono-label">
                {lang === 'zh'
                  ? '偏航与收敛轨迹（DRIFT & CONVERGENCE）'
                  : 'DRIFT & CONVERGENCE TRAJECTORY'}
              </h2>
              <span className="mono story-band-meta tnum">
                {story.driftSeries.length} {lang === 'zh' ? '轮记录' : 'turns'}
              </span>
            </div>
            <DriftSparkline points={story.driftSeries} lang={lang} />
          </section>

          {/* 0-Token Artifact Link */}
          {story.artifactId ? (
            <section className="story-artifact-bar" aria-label="0-Token Artifact">
              <div className="story-artifact-info">
                <span className="mono-label">
                  {lang === 'zh' ? '0-TOKEN 验证成果' : '0-TOKEN VERIFIED ARTIFACT'}
                </span>
                <code className="mono story-artifact-id">{story.artifactId}</code>
              </div>
              <div className="story-artifact-btns">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={artifactBusy}
                  onClick={() => void handleOpenArtifact()}
                >
                  <span>{lang === 'zh' ? '打开成果' : 'Open Artifact'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={artifactBusy}
                  onClick={() => void handleCopyArtifact()}
                >
                  {copiedArtifact ? <Check size={13} /> : <Copy size={13} />}
                  <span>
                    {copiedArtifact
                      ? lang === 'zh'
                        ? '已复制成果'
                        : 'Copied'
                      : lang === 'zh'
                        ? '复制成果'
                        : 'Copy Artifact'}
                  </span>
                </button>
              </div>
            </section>
          ) : null}
        </article>
      )}

      {drawerOpen && artifact ? (
        <ArtifactDrawer artifact={artifact} onClose={() => setDrawerOpen(false)} />
      ) : null}
    </div>
  );
}
