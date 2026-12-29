import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, FileCode2, GitPullRequest, Pencil } from "lucide-react";
import { when, type Decision, type Session } from "./api.js";

type Props = { session: Session; decision?: Decision; onDone: () => void };
const labels = {
  proposed: "Awaiting review",
  approved: "Approved",
  changes_requested: "Changes requested",
  rejected: "Rejected",
  superseded: "Superseded",
};
const outcomes = {
  approve: "Decision approved",
  reject: "Decision rejected",
  request_changes: "Changes requested",
};
type Outcome = keyof typeof outcomes;

function names(values: string[]) {
  return values.join(", ");
}

function readLines(field: HTMLTextAreaElement) {
  const values = field.value
    .split(/\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);
  const problem =
    values.length === 0
      ? "Enter at least one item."
      : values.length > 50
        ? "Use up to 50 entries."
        : values.some((value) => value.length > 500)
          ? "Limit each line to 500 characters."
          : new Set(values).size !== values.length
            ? "Remove duplicate lines."
            : "";
  field.setCustomValidity(problem);
  return values;
}
function useDraftWarning() {
  const dirty = useRef(false);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  return dirty;
}

function Draft({
  session,
  decision,
  onDone,
  cancel,
}: {
  session: Session;
  decision: Decision | undefined;
  onDone: () => void;
  cancel: () => void;
}) {
  const [original] = useState(decision);
  const correcting = original?.status === "approved";
  const predecessor = correcting ? original.id : original?.predecessor;
  const { peers, user } = session.data;
  const fixed = predecessor
    ? (original?.audience ?? [])
    : [...new Set([user, correcting ? user : (original?.author ?? user)])];
  const [audience, setAudience] = useState(
    original?.audience.filter(
      (name) => !predecessor || peers.includes(name),
    ) ?? [user],
  );
  const [maintainers, setMaintainers] = useState(original?.maintainers ?? []);
  const dirty = useDraftWarning();
  const stale =
    decision?.revision !== original?.revision ||
    decision?.status !== original?.status;
  const title = useRef<HTMLInputElement>(null);
  const rationale = useRef<HTMLTextAreaElement>(null);
  const evidence = useRef<HTMLTextAreaElement>(null);
  const components = useRef<HTMLTextAreaElement>(null);
  const unavailable = [...new Set([...audience, ...maintainers])].filter(
    (name) => !peers.includes(name),
  );
  const locked =
    stale ||
    session.busy ||
    session.offline ||
    unavailable.length > 0 ||
    audience.length > 50 ||
    maintainers.length > 50;
  const heading = correcting
    ? "Propose correction"
    : original
      ? "Edit decision"
      : "Propose decision";
  function close() {
    if (
      !session.busy &&
      (!dirty.current || window.confirm("Discard your edits to this decision?"))
    )
      cancel();
  }
  function people(
    group: "audience" | "maintainers",
    selected: string[],
    update: (value: string[]) => void,
  ) {
    return (
      <fieldset>
        <legend>{group === "audience" ? "Audience" : "Maintainers"}</legend>
        {group === "audience" && (
          <p>
            {predecessor
              ? "Corrections keep the original audience."
              : "Only these people can see the proposal. Include the author and anyone who needs to review it."}
          </p>
        )}
        <div className="review-people">
          {[...new Set([...peers, ...selected])].map((person) => (
            <label key={person}>
              <input
                type="checkbox"
                name={group}
                value={person}
                checked={selected.includes(person)}
                disabled={
                  group === "audience" &&
                  (Boolean(predecessor) || fixed.includes(person))
                }
                onChange={(e) =>
                  update(
                    e.currentTarget.checked
                      ? [...selected, person]
                      : selected.filter((name) => name !== person),
                  )
                }
              />
              <span translate="no">
                {person}
                {user === person ? " (you)" : ""}
              </span>
            </label>
          ))}
        </div>
        {selected.length > 50 && <p role="alert">Select up to 50 people</p>}
      </fieldset>
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (
      locked ||
      !title.current ||
      !rationale.current ||
      !evidence.current ||
      !components.current
    )
      return;
    const files = readLines(evidence.current);
    const parts = readLines(components.current);
    for (const field of [title.current, rationale.current])
      field.setCustomValidity(
        field.value.trim() ? "" : "Enter text before submitting.",
      );
    if (!form.reportValidity()) return;
    const proposal = {
      op: "propose_decision" as const,
      ...(predecessor ? { predecessor } : {}),
      title: title.current.value.trim(),
      rationale: rationale.current.value.trim(),
      evidence: files,
      components: parts,
      audience,
      maintainers,
    };
    const input =
      original && !correcting
        ? { ...proposal, id: original.id, revision: original.revision }
        : proposal;
    const saved = await session.change(input, "Proposal sent for review");
    if (saved) {
      dirty.current = false;
      onDone();
    }
  }
  return (
    <form
      className="review-editor"
      onChange={() => {
        dirty.current = true;
      }}
      onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <h2>{heading}</h2>
      {original && (
        <p className="review-meta">
          {correcting ? "If approved, this will replace" : "Editing"} “
          {original.title}” · Revision {original.revision}
        </p>
      )}
      {stale && (
        <p role="alert">
          The decision changed. Return to the latest revision before editing
          again.
        </p>
      )}
      <label>
        Title
        <input
          type="text"
          required
          name="title"
          maxLength={500}
          autoComplete="off"
          ref={title}
          defaultValue={original?.title}
          onInput={(e) => e.currentTarget.setCustomValidity("")}
        />
      </label>
      <label>
        Rationale
        <textarea
          required
          name="rationale"
          maxLength={500}
          autoComplete="off"
          ref={rationale}
          rows={3}
          defaultValue={original?.rationale}
          onInput={(e) => e.currentTarget.setCustomValidity("")}
        />
      </label>
      <label>
        Evidence <span>One source per line</span>
        <textarea
          required
          name="evidence"
          ref={evidence}
          autoComplete="off"
          rows={2}
          spellCheck={false}
          defaultValue={original?.evidence.join("\n")}
          onInput={(e) => e.currentTarget.setCustomValidity("")}
        />
      </label>
      <label>
        Components <span>One per line</span>
        <textarea
          required
          name="components"
          ref={components}
          autoComplete="off"
          rows={2}
          spellCheck={false}
          defaultValue={original?.components.join("\n")}
          onInput={(e) => e.currentTarget.setCustomValidity("")}
        />
      </label>
      {people("audience", audience, setAudience)}
      {people("maintainers", maintainers, setMaintainers)}
      {unavailable.length > 0 && (
        <p role="alert">
          These people no longer have access. Check the selection for{" "}
          {names(unavailable)}.
        </p>
      )}
      <div className="review-actions">
        <button className="primary" type="submit" disabled={locked}>
          {session.busy
            ? "Saving…"
            : original && !correcting
              ? "Submit revision"
              : heading}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={session.busy}
          onClick={close}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function RecordView({
  session,
  decision: d,
  onDone,
  edit,
}: {
  session: Session;
  decision: Decision;
  onDone: () => void;
  edit: () => void;
}) {
  const [note, setNote] = useState("");
  const prior = session.data.decisions.find(
    (item) => item.id === d.predecessor,
  );
  const editable = d.status === "proposed" || d.status === "changes_requested";
  const blocked = session.busy || session.offline;
  async function review(action: Outcome) {
    if (blocked) return;
    if (
      action === "reject" &&
      !window.confirm(
        "Reject revision " + d.revision + " of “" + d.title + "”?",
      )
    )
      return;
    const saved = await session.change(
      {
        op: "review_decision",
        id: d.id,
        revision: d.revision,
        action,
        ...(note.trim() ? { note: note.trim() } : {}),
      },
      outcomes[action],
    );
    if (saved) onDone();
  }
  return (
    <>
      <div className="review-meta">
        <span className="review-state">
          <GitPullRequest aria-hidden="true" />
          {labels[d.status]}
        </span>
        <span>Revision {d.revision}</span>
      </div>
      <h2>{d.title}</h2>
      <p className="review-byline">
        <span translate="no">{d.author}</span> ·{" "}
        <time dateTime={d.updatedAt}>{when(d.updatedAt)}</time>
      </p>
      {d.predecessor && (
        <details className="review-prior">
          <summary>
            {d.status === "approved" || d.status === "superseded"
              ? "Replaces"
              : "Proposed replacement for"}{" "}
            {prior?.title ?? "a previous decision"}
          </summary>
          {prior ? (
            <p>{prior.rationale}</p>
          ) : (
            <p>Earlier revision unavailable</p>
          )}
        </details>
      )}
      <section>
        <h3>Rationale</h3>
        <p>{d.rationale}</p>
      </section>
      <section>
        <h3>Evidence</h3>
        <ul className="review-sources">
          {d.evidence.map((source) => (
            <li key={source}>
              <FileCode2 aria-hidden="true" />
              <code translate="no">{source}</code>
            </li>
          ))}
        </ul>
      </section>
      <dl className="review-facts">
        <dt>Components</dt>
        <dd translate="no">{names(d.components)}</dd>
        <dt>Maintainers</dt>
        <dd>{names(d.maintainers) || "Unassigned"}</dd>
        <dt>Audience</dt>
        <dd>{names(d.audience)}</dd>
      </dl>
      {d.note && (
        <section>
          <h3>Review note</h3>
          <p>{d.note}</p>
        </section>
      )}
      {d.status === "proposed" && (
        <label>
          Review note <span>Optional</span>
          <textarea
            name="note"
            maxLength={500}
            rows={2}
            autoComplete="off"
            value={note}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        </label>
      )}
      {(editable || d.status === "approved") && (
        <div className="review-actions">
          {d.status === "proposed" && (
            <>
              <button
                type="button"
                className="primary"
                disabled={blocked}
                onClick={() => void review("approve")}
              >
                <Check aria-hidden="true" />
                Approve
              </button>
              <button
                type="button"
                className="secondary"
                disabled={blocked}
                onClick={() => void review("request_changes")}
              >
                Request changes
              </button>
            </>
          )}
          <button
            className="secondary review-edit"
            type="button"
            disabled={session.busy}
            onClick={edit}
          >
            <Pencil aria-hidden="true" />
            {editable ? "Edit" : "Propose correction"}
          </button>
          {d.status === "proposed" && (
            <button
              type="button"
              className="review-reject"
              disabled={blocked}
              onClick={() => void review("reject")}
            >
              Reject
            </button>
          )}
        </div>
      )}
    </>
  );
}

function SelectedReview({ session, decision, onDone }: Props) {
  const [editing, setEditing] = useState(!decision);
  const wrapper = useRef<HTMLElement>(null);
  function toggle(value: boolean) {
    setEditing(value);
    requestAnimationFrame(() =>
      (
        wrapper.current?.querySelector<HTMLElement>(
          value ? "input[name=title]" : ".review-edit",
        ) ?? wrapper.current
      )?.focus(),
    );
  }
  return (
    <article
      ref={wrapper}
      className="review"
      tabIndex={-1}
      aria-busy={session.busy}
    >
      {editing || !decision ? (
        <Draft
          session={session}
          decision={decision}
          onDone={() => {
            setEditing(false);
            onDone();
          }}
          cancel={() => (decision ? toggle(false) : onDone())}
        />
      ) : (
        <RecordView
          key={decision.revision + "-" + decision.status}
          session={session}
          decision={decision}
          onDone={onDone}
          edit={() => toggle(true)}
        />
      )}
    </article>
  );
}
export function Review(props: Props) {
  return <SelectedReview key={props.decision?.id ?? "create"} {...props} />;
}
