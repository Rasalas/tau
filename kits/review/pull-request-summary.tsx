import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronRight, Pencil, X } from "lucide-react";
import { errorMessage, type WorkbenchActions } from "tau";
import { RequestMarkdown as Markdown } from "./request-markdown.js";
import type { PullRequestCheck, PullRequestComment, PullRequestDetail, PullRequestReviewer, PullRequestThread, ReviewCommentChip } from "./protocol.js";
import { checksRollup, checksSummary, commentChip } from "./pull-request-logic.js";
import { CommentCard, MarkdownEditor, RollupIcon } from "./pull-request-parts.js";
import { ChecksPipeline } from "./pipeline-view.js";
import type { PullRequestClient } from "./pull-request-client.js";
import { APPROVAL_NOTE, ChipPicker } from "./pull-request-review.js";
import { REVIEW_LABELS } from "./pull-request-list-filters.js";
import { githubHtml } from "./github-html.js";
import { applyCommentFilter, isFinished, type CommentFilter } from "./comment-filter.js";
import { CommentFilterMenu, hiddenByFilter } from "./comment-filter-menu.js";

/** Comments shown at once before "Show older". */
const WINDOW = 10;

const VERDICT_TITLES: Record<PullRequestReviewer["verdict"], string> = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  commented: "Commented",
  dismissed: "Dismissed",
  pending: "Review requested",
};

interface Entry {
  comment: PullRequestComment;
  thread?: PullRequestThread;
}

function Section({ title, aside, defaultOpen = true, anchor, children }: { title: string; aside?: ReactNode; defaultOpen?: boolean; anchor?: RefObject<HTMLElement | null>; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="pr-section" ref={anchor}>
      <header>
        <button className="pr-section-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {title}
        </button>
        <span className="spacer" />
        {aside}
      </header>
      {open ? <div className="pr-section-body">{children}</div> : null}
    </section>
  );
}

/**
 * The request at a glance, in this order: reviewers and labels, the
 * description, the checks, then the comments the filter lets through,
 * windowed. Bots and finished conversations wait behind the filter.
 */
export function PullRequestSummary({ detail, checks, threads, threadsError, actions, onSend, onSaveBody, onRetry, onOpenPath, canEdit, onEdit, onReviewers, onLabels, filter, onFilter, showChecks = true, focusChecks = 0, candidates, client }: {
  detail: PullRequestDetail;
  checks: readonly PullRequestCheck[];
  threads: readonly PullRequestThread[];
  threadsError?: string;
  actions: WorkbenchActions;
  onSend(chip: ReviewCommentChip): void;
  /** Each of these is absent where the provider cannot do it; its control is hidden then. */
  onSaveBody?: ((body: string) => Promise<void>) | undefined;
  onRetry(): void;
  onOpenPath(path: string): void;
  canEdit(comment: PullRequestComment): boolean;
  onEdit(comment: PullRequestComment, body: string): Promise<void>;
  onReviewers?: ((change: { add?: string[]; remove?: string[] }) => Promise<void>) | undefined;
  onLabels?: ((change: { add?: string[]; remove?: string[] }) => Promise<void>) | undefined;
  filter: CommentFilter;
  onFilter(key: keyof CommentFilter, value: boolean): void;
  /** False where the provider reports no checks. */
  showChecks?: boolean;
  /** Set to a new time to open the checks and scroll to them. */
  focusChecks?: number;
  candidates(): Promise<{ labels: Array<{ name: string }>; reviewers: string[] }>;
  /** Reads the checks' workflow files and usual durations. */
  client?: PullRequestClient;
}) {
  const [editingBody, setEditingBody] = useState(false);
  const [chipError, setChipError] = useState<string>();
  const remove = (change: () => Promise<void>) => { setChipError(undefined); change().catch((reason: unknown) => setChipError(errorMessage(reason))); };
  const [newestFirst, setNewestFirst] = useState(true);
  const [shown, setShown] = useState(WINDOW);
  const rollup = checksRollup(checks);
  const checksAnchor = useRef<HTMLElement>(null);
  useEffect(() => { if (focusChecks) checksAnchor.current?.scrollIntoView({ block: "start" }); }, [focusChecks]);

  const entries = useMemo<Entry[]>(() => [
    ...detail.comments.map((comment) => ({ comment })),
    ...threads.flatMap((thread) => thread.comments.map((comment) => ({ comment, thread }))),
  ].sort((left, right) => left.comment.createdAt.localeCompare(right.comment.createdAt)), [detail.comments, threads]);
  const { shown: active, hidden } = useMemo(() => applyCommentFilter(entries, filter, (entry) => entry), [entries, filter]);
  const ordered = newestFirst ? [...active].reverse() : active;
  const total = entries.length;

  const card = ({ comment, thread }: Entry) => (
    <CommentCard
      key={comment.id}
      comment={comment}
      actions={actions}
      {...(isFinished(comment, thread) ? { finished: true } : {})}
      {...(thread ? { where: `${thread.path}${thread.line !== undefined ? `:${thread.line}` : ""}`, outdated: thread.outdated, onOpenWhere: () => onOpenPath(thread.path) } : {})}
      onSend={() => onSend(commentChip(detail, comment, thread))}
      {...(canEdit(comment) ? { onEdit: (body: string) => onEdit(comment, body) } : {})}
    />
  );

  return (
    <div className="pr-summary">
      <dl className="pr-meta-grid">
        {detail.reviewDecision ? <>
          <dt>Review status</dt>
          <dd><span className={`pr-row-review ${detail.reviewDecision}`}>{REVIEW_LABELS[detail.reviewDecision]}</span></dd>
        </> : null}
        <dt>Reviewers</dt>
        <dd>
          {detail.reviewers.length === 0 ? <span className="pr-none">None</span> : detail.reviewers.map((reviewer) => (
            <span key={reviewer.login} className={`pr-reviewer verdict-${reviewer.verdict}`} title={`${reviewer.login} — ${VERDICT_TITLES[reviewer.verdict]}`}>
              <i aria-hidden="true" />{reviewer.team ? `@${reviewer.login}` : reviewer.login}
              <span className="pr-sr"> — {VERDICT_TITLES[reviewer.verdict]}</span>
              {reviewer.verdict === "pending" && onReviewers ? <button className="pr-chip-remove" aria-label={`Remove ${reviewer.login} from the reviewers`} title="Remove the review request" onClick={() => remove(() => onReviewers({ remove: [reviewer.login] }))}><X size={9} /></button> : null}
            </span>
          ))}
          {detail.approvalAdvisory && detail.reviewers.some((reviewer) => reviewer.verdict === "approved" && !reviewer.team && reviewer.login.toLowerCase() === detail.viewer?.toLowerCase())
            ? <span className="pr-none">{APPROVAL_NOTE}</span> : null}
          {onReviewers ? <ChipPicker label="Request a review" taken={detail.reviewers.map((reviewer) => reviewer.login)} allowTyped load={async () => (await candidates()).reviewers.filter((login) => login !== detail.author?.login)} onAdd={(login) => onReviewers({ add: [login] })} /> : null}
        </dd>
        {onLabels || detail.labels.length > 0 ? <><dt>Labels</dt>
        <dd>
          {detail.labels.length === 0 ? <span className="pr-none">None</span> : detail.labels.map((label) => (
            <span key={label.name} className="pr-label">
              {/* The host's own label colour is data, drawn as a dot only. */}
              <i aria-hidden="true" style={label.color ? { background: `#${label.color}` } : undefined} />{label.name}
              {onLabels ? <button className="pr-chip-remove" aria-label={`Remove the label ${label.name}`} title="Remove the label" onClick={() => remove(() => onLabels({ remove: [label.name] }))}><X size={9} /></button> : null}
            </span>
          ))}
          {onLabels ? <ChipPicker label="Add a label" taken={detail.labels.map((label) => label.name)} load={async () => (await candidates()).labels.map((label) => label.name)} onAdd={(name) => onLabels({ add: [name] })} /> : null}
        </dd></> : null}
      </dl>
      {chipError ? <p className="pr-error" role="alert">{chipError}</p> : null}

      <Section
        title="Description"
        aside={editingBody || !onSaveBody ? null : <button className="icon-button compact pr-edit-body" aria-label="Edit description" title="Edit description" onClick={() => setEditingBody(true)}><Pencil size={12} /></button>}
      >
        {editingBody && onSaveBody
          ? <MarkdownEditor label="Description" initial={detail.body} allowEmpty onSave={async (body) => { await onSaveBody(body); setEditingBody(false); }} onCancel={() => setEditingBody(false)} />
          : detail.body.trim() ? <div className="pr-comment-body"><Markdown html={githubHtml}>{detail.body}</Markdown></div> : <p className="pr-empty"><em>No description provided.</em></p>}
      </Section>

      {showChecks ? (
        <Section key={focusChecks} anchor={checksAnchor} title="Checks" defaultOpen={Boolean(focusChecks) || rollup === "failing"} aside={<span className="pr-section-note">{rollup ? <RollupIcon rollup={rollup} required={checks.some((check) => check.required === true)} /> : null}{checksSummary(checks)}</span>}>
          <ChecksPipeline client={client} url={detail.ref.url} checks={checks} actions={actions} />
        </Section>
      ) : null}

      <Section
        title={`Comments (${total})`}
        aside={<><CommentFilterMenu filter={filter} hidden={hidden} onChange={onFilter} /><button className="text-button" onClick={() => setNewestFirst(!newestFirst)}>{newestFirst ? "Newest first" : "Oldest first"}</button></>}
      >
        {threadsError ? (
          <div className="pr-unavailable compact" role="alert">
            <strong>Could not load the conversations on the code</strong>
            <p>{threadsError}</p>
            <button className="mini-button" onClick={onRetry}>Retry</button>
          </div>
        ) : null}
        {total === 0 ? <p className="pr-empty">No comments yet.</p> : active.length === 0 ? <p className="pr-empty">{hiddenByFilter(hidden)}</p> : null}
        {ordered.slice(0, shown).map(card)}
        {ordered.length > shown ? (
          <button className="text-button pr-more" onClick={() => setShown(shown + WINDOW)}>Show {Math.min(WINDOW, ordered.length - shown)} more comments ({ordered.length - shown} hidden)</button>
        ) : shown > WINDOW ? (
          <button className="text-button pr-more" onClick={() => setShown(WINDOW)}>Show only {WINDOW} comments</button>
        ) : null}
      </Section>
    </div>
  );
}
