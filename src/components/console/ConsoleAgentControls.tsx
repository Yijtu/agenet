import { useI18n } from '../../core/i18n.ts';
import {
  setWorkerCap,
  setWorkerPrivacy,
  toggleWorker,
  useNetworkState,
  useSpotPrice,
} from '../../core/store.ts';
import type { PrivacyTier } from '../../core/types.ts';
import { CONSOLE_COPY, fillTemplate } from './ConsoleCopy.ts';
import { PRIVACY_LABEL_KEY, formatNumber } from './ConsoleFormat.ts';

const PRIVACY_TIERS: readonly PrivacyTier[] = ['public', 'sanitized', 'private'];

/**
 * Own-worker controls: availability switch, default privacy tier, and idle
 * daily credit cap. Community workers appear only as one quiet capacity line.
 */
export default function ConsoleAgentControls() {
  const { t, lang } = useI18n();
  const copy = CONSOLE_COPY[lang];
  const state = useNetworkState();
  const spotPrice = useSpotPrice();

  const ownWorkers = state.workers.filter((worker) => worker.kind === 'own');
  const onlineCount = state.workers.filter((worker) => worker.online).length;
  const communityWorkers = state.workers.filter((worker) => worker.kind === 'community');
  const communityOnline = communityWorkers.filter((worker) => worker.online).length;
  const communityCapacity = communityWorkers
    .filter((worker) => worker.online)
    .reduce((sum, worker) => sum + Math.max(0, worker.dailyCapCredits), 0);
  const rate = spotPrice.toFixed(2);

  return (
    <section
      className="panel console-panel console-agents"
      aria-labelledby="console-agents-title"
    >
      <div className="panel-head console-panel-head console-agents-head">
        <h2 id="console-agents-title">{copy.agentsTitle}</h2>
        <span
          className="console-spot"
          data-testid="console-spot"
          title={t('topbar.spotAria', { online: onlineCount, rate })}
        >
          <span
            className={`status-dot ${onlineCount > 0 ? 'is-green' : 'is-faint'}`}
            aria-hidden="true"
          />
          <span>{t('nodes.online', { online: onlineCount })}</span>
          <span className="console-spot-sep" aria-hidden="true">
            ·
          </span>
          <span className="console-spot-rate tnum">{rate}</span>
          <span className="console-spot-unit">{t('spot.unit')}</span>
        </span>
      </div>

      {ownWorkers.length === 0 ? (
        <p className="console-agents-empty">{copy.agentsEmpty}</p>
      ) : (
        <ul className="console-workers">
          {ownWorkers.map((worker) => {
            const regionLabel =
              worker.region === 'Local device' ? copy.localDevice : worker.region;
            const stateLabel = worker.online ? t('worker.online') : t('worker.offline');
            const privacyLabelId = `console-privacy-label-${worker.id}`;
            const capInputId = `console-cap-${worker.id}`;
            return (
              <li key={worker.id} className="console-worker">
                <div className="console-worker-head">
                  <div className="console-worker-id">
                    <span
                      className={`status-dot ${worker.online ? 'is-green' : 'is-faint'}`}
                      aria-hidden="true"
                    />
                    <h3 className="console-worker-name">{worker.name}</h3>
                  </div>
                  <div className="console-worker-status">
                    <span className="console-worker-state">{stateLabel}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={worker.online}
                      aria-label={`${worker.name} · ${copy.workerToggleAria}`}
                      className="console-switch"
                      data-testid={`worker-toggle-${worker.id}`}
                      onClick={() => toggleWorker(worker.id)}
                    >
                      <span className="console-switch-thumb" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="console-worker-sub">
                  <span className="console-worker-platform">
                    {worker.platform} · {regionLabel}
                  </span>
                  <span className="console-worker-usage">
                    <span className="console-worker-usage-label">{t('worker.usedToday')}</span>
                    <span className="console-worker-usage-value tnum">
                      {formatNumber(worker.usedTodayCredits, lang)} /{' '}
                      {formatNumber(worker.dailyCapCredits, lang)} cr
                    </span>
                  </span>
                </div>

                {worker.capabilities.length > 0 ? (
                  <p className="console-worker-caps" title={worker.capabilities.join(', ')}>
                    {worker.capabilities.join(' · ')}
                  </p>
                ) : null}

                <div className="console-worker-controls">
                  <div className="console-control">
                    <span className="console-control-label" id={privacyLabelId}>
                      {t('worker.defaultPrivacy')}
                    </span>
                    <div
                      className="console-segmented"
                      role="group"
                      aria-labelledby={privacyLabelId}
                      data-testid={`worker-privacy-${worker.id}`}
                    >
                      {PRIVACY_TIERS.map((tier) => {
                        const active = worker.defaultPrivacy === tier;
                        return (
                          <button
                            key={tier}
                            type="button"
                            className="console-seg-option"
                            aria-pressed={active}
                            data-testid={`worker-privacy-${worker.id}-${tier}`}
                            onClick={() => setWorkerPrivacy(worker.id, tier)}
                          >
                            <span
                              className={`console-tier-dot is-${tier}`}
                              aria-hidden="true"
                            />
                            {t(PRIVACY_LABEL_KEY[tier])}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="console-control">
                    <div className="console-control-head">
                      <label className="console-control-label" htmlFor={capInputId}>
                        {t('worker.dailyCap')}
                      </label>
                      <span className="console-control-readout tnum">
                        {formatNumber(worker.dailyCapCredits, lang)} cr/day
                      </span>
                    </div>
                    <input
                      id={capInputId}
                      type="range"
                      className="console-range"
                      min={0}
                      max={500}
                      step={5}
                      value={worker.dailyCapCredits}
                      aria-valuetext={`${worker.dailyCapCredits} cr/day`}
                      data-testid={`worker-cap-${worker.id}`}
                      onChange={(event) =>
                        setWorkerCap(worker.id, Number(event.target.value))
                      }
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="console-community">
        <span className="console-community-label">{t('worker.community')}</span>
        <span className="console-community-value">
          {fillTemplate(copy.communitySummary, {
            online: communityOnline,
            total: communityWorkers.length,
            capacity: formatNumber(communityCapacity, lang),
          })}
        </span>
      </div>
    </section>
  );
}
