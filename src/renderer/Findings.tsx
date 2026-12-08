import type { Comparison } from '../main/compare';
import type { SectionReview } from '../main/review';

const severityLabels = { outdated: 'Outdated', deprecated: 'Deprecated', risk: 'Risk', verify: 'Verify' } as const;

/** What the update review found in one section, above the board it was made from. */
export function ReviewPanel({ review, onPage }: { review: SectionReview; onPage: (page: number) => void }) {
  if (review.findings.length === 0) {
    return (
      <section className="review clear" aria-label="Update review">
        <p className="eyebrow">Update review</p>
        <p className="review-clear">Nothing to update was found in this section.</p>
      </section>
    );
  }
  return (
    <section className="review" aria-label="Update review">
      <p className="eyebrow">
        Update review
        <span className="count">{review.findings.length}</span>
      </p>
      {review.findings.map((finding, index) => (
        <article key={`${finding.title}-${index}`} className={`finding ${finding.severity}`}>
          <h3>
            <span className="severity">{severityLabels[finding.severity]}</span>
            {finding.title}
          </h3>
          <dl>
            <dt>The document says</dt>
            <dd>{finding.claim}</dd>
            <dt>Why it changed</dt>
            <dd>{finding.reason}</dd>
            <dt>Suggested update</dt>
            <dd>{finding.suggestion}</dd>
          </dl>
          <button type="button" className="page-chip" onClick={() => onPage(finding.page)}>{`Page ${finding.page}`}</button>
        </article>
      ))}
    </section>
  );
}

const statusWords = { changed: 'Changed', added: 'Added', removed: 'Removed', unchanged: 'Unchanged', failed: 'Failed' } as const;
const kindWords = { added: 'Added', removed: 'Removed', changed: 'Changed' } as const;

export function comparisonSummary(comparison: Comparison): string {
  const count = (status: keyof typeof statusWords): number =>
    comparison.sections.filter((section) => section.status === status).length;
  const parts = [
    `${count('changed')} changed`,
    `${count('added')} added`,
    `${count('removed')} removed`,
    `${count('unchanged')} unchanged`,
  ];
  if (count('failed') > 0) {
    parts.push(`${count('failed')} failed`);
  }
  return parts.join(' · ');
}

/** The section-by-section result of comparing two versions. Unchanged sections are counted, not listed. */
export function ComparisonView({ comparison }: { comparison: Comparison }) {
  const listed = comparison.sections.filter((section) => section.status !== 'unchanged');
  if (listed.length === 0) {
    return <p className="comparison-empty">The two versions say the same thing.</p>;
  }
  return (
    <ul className="comparison" aria-label="Changes">
      {listed.map((section, index) => (
        <li key={`${section.title}-${index}`} className={`comparison-section ${section.status}`}>
          <div className="comparison-head">
            <h3>{section.title}</h3>
            <span className="comparison-status">{statusWords[section.status]}</span>
          </div>
          <p className="comparison-summary">{section.summary}</p>
          {section.changes.map((change, changeIndex) => (
            <article key={`${change.title}-${changeIndex}`} className={`change ${change.kind}`}>
              <h4>
                <span className="severity">{kindWords[change.kind]}</span>
                {change.title}
              </h4>
              <dl>
                {change.before !== '' ? (
                  <>
                    <dt>Before</dt>
                    <dd>{change.before}</dd>
                  </>
                ) : null}
                {change.after !== '' ? (
                  <>
                    <dt>After</dt>
                    <dd>{change.after}</dd>
                  </>
                ) : null}
                {change.impact !== '' ? (
                  <>
                    <dt>Impact</dt>
                    <dd>{change.impact}</dd>
                  </>
                ) : null}
              </dl>
            </article>
          ))}
        </li>
      ))}
    </ul>
  );
}
