import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import DriftSparkline from '../components/DriftSparkline.tsx';
import ArtifactDrawer from '../components/explore/ArtifactDrawer.tsx';
import ArtifactRow from '../components/explore/ArtifactRow.tsx';
import { COPY, fill, formatCredits, type ExploreCopy } from '../components/explore/copy.ts';
import GoalCard from '../components/explore/GoalCard.tsx';
import { ArrowUpRight } from '../components/Icons.tsx';
import { useI18n } from '../core/i18n.ts';
import { navigate } from '../core/router.ts';
import { dispatchGoal, getNetworkState, joinPool, useNetworkState } from '../core/store.ts';
import type { FieldNoteStory, SynthesizedGoal } from '../core/types.ts';
import '../styles/explore.css';

type TabId = 'all' | 'pooling' | 'emergent' | 'artifacts';
const TABS: readonly TabId[] = ['all', 'pooling', 'emergent', 'artifacts'];
const TOAST_MS = 3200;

function tabLabel(tab: TabId, copy: ExploreCopy): string {
  switch (tab) {
    case 'all':
      return copy.tabAll;
    case 'pooling':
      return copy.tabPooling;
    case 'emergent':
      return copy.tabEmergent;
    case 'artifacts':
      return copy.tabArtifacts;
  }
}

export default function ExplorePage() {
  const { lang } = useI18n();
  const copy = COPY[lang];
  const state = useNetworkState();

  const [tab, setTab] = useState<TabId>('all');
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const [stories, setStories] = useState<FieldNoteStory[]>([]);
  const [storiesLoaded, setStoriesLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    let active = true;
    fetch('/api/stories')
      .then(async (res) => {
        if (!active || !res.ok) return;
        const data = (await res.json()) as { stories?: FieldNoteStory[] };
        if (active && Array.isArray(data.stories)) setStories(data.stories);
      })
      .catch(() => {
        /* Keep empty state cleanly on network failure */
      })
      .finally(() => {
        if (active) setStoriesLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const { activeGoals, pooledGoals, emergentGoals, artifacts } = useMemo(() => {
    const active = state.goals.filter(
      (goal) => goal.status !== 'dismissed' && goal.privacy !== 'private',
    );
    return {
      activeGoals: active,
      pooledGoals: active.filter((goal) => goal.kind === 'pooled'),
      emergentGoals: active.filter((goal) => goal.kind === 'emergent'),
      artifacts: state.artifacts,
    };
  }, [state.goals, state.artifacts]);

  const counts: Record<TabId, number> = {
    all: activeGoals.length + artifacts.length,
    pooling: pooledGoals.length,
    emergent: emergentGoals.length,
    artifacts: artifacts.length,
  };

  const totalSolo = activeGoals.reduce((sum, g) => sum + g.soloCostCredits, 0);
  const totalSplit = activeGoals.reduce((sum, g) => sum + g.splitCredits, 0);
  const averageSavings =
    activeGoals.length > 0
      ? Math.round(activeGoals.reduce((sum, goal) => sum + goal.savingsPct, 0) / activeGoals.length)
      : 0;
  const collapseWidth =
    totalSolo > 0 ? Math.max(15, Math.min(100, Math.round((totalSplit / totalSolo) * 100))) : 43;

  const announce = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null;
      setNotice(null);
    }, TOAST_MS);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    },
    [],
  );

  const closeArtifact = useCallback(() => setOpenArtifactId(null), []);

  function handleJoin(goalId: string): void {
    if (!joinPool(goalId)) return;
    const updated = getNetworkState().goals.find((goal) => goal.id === goalId);
    if (!updated) return;
    const amount = `${formatCredits(updated.splitCredits, lang)} ${copy.creditsWord}`;
    announce(fill(copy.reservedToast, { amount }));
  }

  function handleDispatch(goalId: string): void {
    if (!dispatchGoal(goalId)) return;
    const next = getNetworkState();
    const goal = next.goals.find((candidate) => candidate.id === goalId);
    const worker = goal?.workerId
      ? next.workers.find((candidate) => candidate.id === goal.workerId)
      : undefined;
    announce(worker ? fill(copy.dispatchedToast, { worker: worker.name }) : copy.dispatchedNoWorker);
  }

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index + TABS.length - 1) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    else return;

    event.preventDefault();
    const nextTab = TABS[nextIndex];
    if (!nextTab) return;
    setTab(nextTab);
    tabRefs.current[nextIndex]?.focus();
  }

  const showGoals = tab !== 'artifacts';
  const showArtifacts = tab === 'all' || tab === 'artifacts';
  const goalsForTab: readonly SynthesizedGoal[] =
    tab === 'pooling' ? pooledGoals : tab === 'emergent' ? emergentGoals : activeGoals;
  const openArtifact = openArtifactId
    ? (artifacts.find((artifact) => artifact.id === openArtifactId) ?? null)
    : null;

  return (
    <div className="page explore-page">
      {/* Exchange Hero & Kinetic Cost-Collapse Strip */}
      <header className="ex-hero">
        <div className="ex-hero-copy">
          <p className="eyebrow">02 // COMPUTE POOL EXCHANGE</p>
          <h1 className="ex-title">
            {lang === 'zh' ? (
              <>
                算力共算<span className="is-accent">交易所</span>与成果金库
              </>
            ) : (
              <>
                Compute Pool <em className="serif-accent is-accent">Exchange</em> &amp; Vault
              </>
            )}
          </h1>
          <p className="ex-lede">{copy.lede}</p>
        </div>

        <div className="ex-collapse-meter">
          <div className="ex-collapse-head mono tnum">
            <span>
              {lang === 'zh' ? '全市场单干成本' : 'SOLO TOTAL'}:{' '}
              <strong>{formatCredits(totalSolo, lang)} cr</strong>
            </span>
            <span className="is-green">
              {lang === 'zh' ? '平均压缩' : 'AVG COMPRESSION'} -{averageSavings}%
            </span>
          </div>

          <div className="ex-collapse-bars" aria-hidden="true">
            <div className="ex-bar-solo" />
            <div className="ex-bar-split" style={{ width: `${collapseWidth}%` }}>
              <span className="mono tnum">{formatCredits(totalSplit, lang)} cr</span>
            </div>
          </div>

          <div className="ex-collapse-foot mono tnum">
            <span>{activeGoals.length} {lang === 'zh' ? '张开放共算票据' : 'OPEN TICKETS'}</span>
            <span>{artifacts.length} {lang === 'zh' ? '份带哈希凭证成果' : 'VERIFIED SPECIMENS'}</span>
          </div>
        </div>
      </header>

      {/* Filter Bar */}
      <div className="ex-toolbar">
        <div className="ex-tabs" role="tablist" aria-label={copy.tabsLabel}>
          {TABS.map((tabId, index) => (
            <button
              key={tabId}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`explore-tab-${tabId}`}
              aria-selected={tab === tabId}
              aria-controls="explore-panel"
              tabIndex={tab === tabId ? 0 : -1}
              className={`pill ex-tab${tab === tabId ? ' is-active' : ''}`}
              data-testid={`explore-tab-${tabId}`}
              onClick={() => setTab(tabId)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              <span>{tabLabel(tabId, copy)}</span>
              <span className="mono tnum">{counts[tabId]}</span>
            </button>
          ))}
        </div>
        <p className="ex-hint mono">{copy.toolbarHint}</p>
      </div>

      <div
        className="ex-body"
        id="explore-panel"
        role="tabpanel"
        aria-labelledby={`explore-tab-${tab}`}
      >
        {showGoals ? (
          <section className="ex-section" aria-labelledby="explore-goals-title">
            <div className="ex-section-head">
              <h2 id="explore-goals-title" className="ex-section-title">
                <span className="mono ex-idx">01</span>
                <span>{copy.goalsHeading}</span>
              </h2>
              <span className="mono ex-meta tnum">
                {fill(copy.goalsMeta, { count: goalsForTab.length })}
              </span>
            </div>

            {goalsForTab.length === 0 ? (
              <div className="panel empty-state">
                <p className="empty-state-title">{copy.emptyGoalsTitle}</p>
                <p>{copy.emptyGoalsHint}</p>
              </div>
            ) : (
              <div className="ticket-stack">
                {goalsForTab.map((goal) => (
                  <GoalCard
                    key={goal.id}
                    goal={goal}
                    intents={state.intents}
                    workers={state.workers}
                    joined={state.joinedGoalIds.includes(goal.id)}
                    onJoin={handleJoin}
                    onDispatch={handleDispatch}
                  />
                ))}
              </div>
            )}
          </section>
        ) : null}

        {showArtifacts ? (
          <section className="ex-section" aria-labelledby="explore-artifacts-title">
            <div className="ex-section-head">
              <h2 id="explore-artifacts-title" className="ex-section-title">
                <span className="mono ex-idx">02</span>
                <span>{copy.artifactsHeading}</span>
              </h2>
              <span className="mono ex-meta tnum">
                {fill(copy.artifactsMeta, { count: artifacts.length })}
              </span>
            </div>

            <div className="specimen-grid">
              {artifacts.map((artifact, index) => (
                <ArtifactRow
                  key={artifact.id}
                  artifact={artifact}
                  index={index}
                  onOpen={setOpenArtifactId}
                />
              ))}
            </div>
          </section>
        ) : null}

        <section className="ex-section" aria-labelledby="explore-stories-title">
          <div className="ex-section-head">
            <h2 id="explore-stories-title" className="ex-section-title">
              <span className="mono ex-idx">03</span>
              <span>
                {lang === 'zh' ? '公开涌现战报（Field Notes）' : 'Public Field Notes'}
              </span>
            </h2>
            <span className="mono ex-meta tnum">
              {stories.length} {lang === 'zh' ? '篇已验证战报' : 'verified'}
            </span>
          </div>

          {stories.length === 0 ? (
            <div className="panel empty-state field-notes-empty">
              <p className="empty-state-title">
                {storiesLoaded
                  ? lang === 'zh'
                    ? '暂无公开涌现战报'
                    : 'No public Field Notes yet'
                  : lang === 'zh'
                    ? '正在加载公开涌现战报…'
                    : 'Loading public Field Notes…'}
              </p>
              <p>
                {lang === 'zh'
                  ? '仅展示 D1 中真实完成的公开/脱敏验证目标，不填充演示假数据。'
                  : 'Displays real verified public/sanitized goals from D1 only — zero synthetic entries.'}
              </p>
            </div>
          ) : (
            <div className="field-notes-grid">
              {stories.map((story) => (
                <a
                  key={story.id}
                  href={`/stories/${encodeURIComponent(story.id)}`}
                  className="field-note-card"
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigate(`/stories/${encodeURIComponent(story.id)}`);
                  }}
                >
                  <div className="field-note-top">
                    <span
                      className={`badge ${
                        story.kind === 'emergent' ? 'badge-emergent' : 'badge-pooled'
                      }`}
                    >
                      {lang === 'zh'
                        ? story.kind === 'emergent'
                          ? '涌现'
                          : '共算'
                        : story.kind}
                    </span>
                    <span className="mono tnum field-note-save">-{story.savingsPct}%</span>
                  </div>
                  <h3 className="field-note-title">
                    {lang === 'zh' ? story.titleZh : story.title}
                  </h3>
                  <p className="field-note-headline">
                    {lang === 'zh' ? story.headlineZh : story.headline}
                  </p>
                  <DriftSparkline points={story.driftSeries} lang={lang} compact />
                  <div className="field-note-foot mono tnum">
                    <span>
                      {story.participantCount} {lang === 'zh' ? '节点' : 'agents'} ·{' '}
                      {formatCredits(story.soloCostCredits, lang)} →{' '}
                      {formatCredits(story.splitCredits, lang)} cr
                    </span>
                    <span className="field-note-open">
                      <ArrowUpRight size={13} />
                    </span>
                  </div>
                </a>
              ))}
            </div>
          )}
        </section>
      </div>

      {openArtifact ? <ArtifactDrawer artifact={openArtifact} onClose={closeArtifact} /> : null}

      <div className="toast-region" role="status" aria-live="polite" aria-atomic="true">
        {notice ? <div className="toast">{notice}</div> : null}
      </div>
    </div>
  );
}
