/**
 * Explore market — verified artifact index row.
 *
 * The whole row opens the reader via a stretched button on the title. Proof
 * badges use the green surgical tint; the provenance hash is shortened here
 * and shown in full inside the drawer.
 */

import { localized, useI18n } from '../../core/i18n.ts';
import type { Artifact } from '../../core/types.ts';
import { ArrowUpRight, Check } from '../Icons.tsx';
import {
  ARTIFACT_KIND_KEYS,
  COPY,
  VERIFICATION_KEYS,
  fill,
  formatDate,
  shortenHash,
} from './copy.ts';

interface ArtifactRowProps {
  artifact: Artifact;
  index: number;
  onOpen: (artifactId: string) => void;
}

export default function ArtifactRow({ artifact, index, onOpen }: ArtifactRowProps) {
  const { lang, t } = useI18n();
  const copy = COPY[lang];
  const title = localized(artifact.titleI18n, artifact.title, lang);
  const summary = localized(artifact.summaryI18n, artifact.summary, lang);

  return (
    <article className="explore-artifact" data-testid={`artifact-card-${artifact.id}`}>
      <span className="explore-artifact-index tnum" aria-hidden="true">
        {String(index + 1).padStart(2, '0')}
      </span>

      <div className="explore-artifact-body">
        <div className="explore-artifact-top">
          <div className="explore-artifact-badges">
            <span className="badge">{t(ARTIFACT_KIND_KEYS[artifact.kind])}</span>
            {artifact.verification.map((method) => (
              <span key={method} className="badge badge-green">
                <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                {t(VERIFICATION_KEYS[method])}
              </span>
            ))}
          </div>
          <span className="explore-affordance" aria-hidden="true">
            {copy.readLabel}
            <ArrowUpRight size={13} strokeWidth={1.5} />
          </span>
        </div>

        <h3 className="explore-artifact-title">
          <button
            type="button"
            className="explore-artifact-open"
            aria-haspopup="dialog"
            aria-label={fill(copy.openArtifact, { title })}
            onClick={() => onOpen(artifact.id)}
          >
            {title}
          </button>
        </h3>

        <p className="explore-artifact-summary">{summary}</p>

        <div className="explore-artifact-meta">
          <span className="explore-artifact-meta-item">
            <span className="mono-label">{copy.workerLabel}</span>
            <span>{artifact.workerName ?? copy.unattributed}</span>
          </span>
          <span className="explore-artifact-meta-item">
            <span className="mono-label">{copy.dateLabel}</span>
            <time dateTime={artifact.createdAt} className="tnum">
              {formatDate(artifact.createdAt, lang)}
            </time>
          </span>
          <span className="explore-artifact-meta-item">
            <span className="mono-label">{copy.provenanceLabel}</span>
            <code className="explore-hash" title={artifact.provenanceHash}>
              {shortenHash(artifact.provenanceHash)}
            </code>
          </span>
        </div>

        {artifact.tags.length > 0 ? (
          <ul className="explore-tag-list">
            {artifact.tags.map((tag) => (
              <li key={tag} className="explore-tag">
                #{tag}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </article>
  );
}
