import { useEffect, useState, useRef, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FileCheck2,
  FileCode2,
  GitBranch,
  Inbox,
  KeyRound,
  LogOut,
  MessageSquare,
  Network,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  initialToken,
  results,
  when,
  type Message,
  type Decision,
  type Session,
  type Task,
} from "./api.js";
import { useWorkspace } from "./session.js";
import { Review } from "./review.js";
import { MapView } from "./map.js";

const pages = {
  Queue: Inbox,
  Decisions: FileCheck2,
  "Dependency map": Network,
  Activity,
  Search,
  Privacy: ShieldCheck,
};
type Page = keyof typeof pages;
type Item =
  | { kind: "Conflict" | "Overlap"; t: Task; key: string }
  | { kind: "Review"; d: Decision; key: string }
  | { kind: "Question"; m: Message; key: string };
function collect(s: Session): Item[] {
  const { matches, decisions, history, user } = s.data;
  return [
    ...matches.map(
      (t): Item => ({
        kind: t.impact === "incompatible" ? "Conflict" : "Overlap",
        key: t.ownTask + "." + t.task,
        t,
      }),
    ),
    ...decisions
      .filter(
        (d) => d.status === "proposed" || d.status === "changes_requested",
      )
      .map((d): Item => ({ kind: "Review", key: d.id, d })),
    ...history
      .filter((m) => m.recipient === user && m.status !== "acknowledged")
      .map(
        (m): Item => ({ kind: "Question", m, key: m.sender + "." + m.event }),
      ),
  ];
}
function Brand() {
  return (
    <span className="brand">
      <img src="/otter.svg" alt="" width="39" height="39" />
      Otter
    </span>
  );
}
function Person({ name }: { name: string }) {
  return (
    <span className="person">
      <span
        aria-hidden="true"
        className={"avatar tone" + (name.charCodeAt(0) % 4)}
      >
        {name[0]}
      </span>
      {name}
    </span>
  );
}
function App() {
  const w = useWorkspace();
  const [form, setForm] = useState("");
  const [boot] = useState(initialToken);
  useEffect(() => {
    if (w.notice?.kind !== "success") return;
    const timer = window.setTimeout(w.dismissNotice, 4000);
    return () => window.clearTimeout(timer);
  }, [w.notice]);
  useEffect(() => {
    if (boot) w.signIn(boot);
  }, [boot]);
  const note = w.notice && (
    <div role="status" className={"notice " + w.notice.kind}>
      {w.notice.text}
      <button
        className="icon"
        onClick={w.dismissNotice}
        aria-label="Dismiss notification"
      >
        <X />
      </button>
    </div>
  );
  if (!w.data)
    return (
      <main className="login">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            w.signIn(form);
            setForm("");
          }}
        >
          <Brand />
          <h1>Open your workspace</h1>
          <label>
            Dashboard token
            <input
              type="password"
              name="token"
              autoComplete="current-password"
              required
              value={form}
              onChange={(e) => setForm(e.target.value)}
            />
          </label>
          <p>
            Use your personal dashboard token. Agent tokens cannot open this
            workspace.
          </p>
          <button disabled={w.busy} className="primary">
            <KeyRound />
            {w.busy ? "Connecting..." : "Sign in"}
          </button>
          {note}
        </form>
      </main>
    );
  return (
    <>
      {note}
      <Workspace s={{ ...w, data: w.data }} exit={w.signOut} />
    </>
  );
}
function Workspace({ s, exit }: { s: Session; exit: () => void }) {
  const { user, project, org } = s.data;
  const [page, setPage] = useState<Page>("Queue");
  const [selected, setSelected] = useState<string>();
  const [filter, setFilter] = useState("All");
  const [detail, setDetail] = useState(false);
  const [menu, setMenu] = useState(false);
  const [writing, setWriting] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ term: string; ids: string[] }>();
  const [account, setAccount] = useState(false);
  const focus = useRef<HTMLElement>(null);
  const items = collect(s);
  const visible = items.filter((i) => filter === "All" || i.kind === filter);
  const current = visible.find((i) => i.key === selected) ?? visible[0];
  function go(next: Page, id?: string) {
    setPage(next);
    setSelected(id);
    setFilter("All");
    setWriting(false);
    setMenu(false);
    setDetail(Boolean(id));
    setAccount(false);
    if (next !== "Search") focus.current?.focus();
  }
  function pick(key: string) {
    setSelected(key);
    setDetail(true);
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        go("Search");
      }
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        setAccount(false);
        setMenu(false);
        setDetail(false);
        setWriting(false);
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  const decisions =
    page === "Search"
      ? (search?.ids.flatMap((id) =>
          s.data.decisions.filter(
            (d) => d.id === id && d.status === "approved",
          ),
        ) ?? [])
      : s.data.decisions;
  const record = decisions.find((d) => d.id === selected) ?? decisions[0];
  async function find(e: FormEvent) {
    e.preventDefault();
    const term = query.trim();
    if (!term) return;
    const found = await s.query(
      { op: "search_knowledge", query: term },
      results,
    );
    if (found) {
      s.refresh();
      setSearch({ term, ids: found.decisions.map((d) => d.id) });
      setSelected(undefined);
      setDetail(false);
    }
  }
  const actions = page === "Queue" || page === "Decisions";
  const discussion =
    current && "m" in current
      ? current.m.sender
      : current && "t" in current
        ? current.t.owner
        : undefined;
  return (
    <>
      <a href="#work" className="skip">
        Skip to workspace
      </a>
      <header>
        <div className="top">
          <button
            aria-label="Otter home"
            className="home"
            onClick={() => go("Queue")}
          >
            <Brand />
          </button>
          <button
            aria-label="Workspace menu"
            className="mobile secondary"
            onClick={() => setMenu(!menu)}
            aria-expanded={menu}
          >
            {page}
            <ChevronDown />
          </button>
          <nav className={menu ? "open" : ""} aria-label="Workspace">
            {(Object.keys(pages) as Page[]).map((label) => {
              if (label === "Search" || label === "Privacy") return null;
              const Icon = pages[label];
              return (
                <button
                  key={label}
                  onClick={() => go(label)}
                  aria-current={page === label ? "page" : undefined}
                >
                  <Icon />
                  {label}
                  {label === "Queue" && (
                    <span className="counter">{items.length}</span>
                  )}
                </button>
              );
            })}
          </nav>
          <div className="tools">
            <button
              aria-label="Search decisions"
              className="icon"
              onClick={() => go("Search")}
            >
              <Search />
            </button>
            <button
              aria-label="Privacy and sharing"
              className="icon"
              onClick={() => go("Privacy")}
            >
              <Settings2 />
            </button>
            <button
              className="account"
              aria-expanded={account}
              aria-label="Account"
              onClick={() => setAccount(!account)}
            >
              <Person name={user} />
              <ChevronDown />
            </button>
            {account && (
              <div className="popover">
                <b>
                  {user} / {project}
                </b>
                <button onClick={() => go("Privacy")}>
                  <ShieldCheck />
                  Privacy and sharing
                </button>
                <button onClick={exit}>
                  <LogOut />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      <main id="work" tabIndex={-1} ref={focus}>
        <div className="head">
          <div>
            <div className="crumb">
              <GitBranch />
              {org}
              <ChevronRight />
              {project}
            </div>
            <h1>{page === "Queue" ? "Your queue" : page}</h1>
          </div>
          <div className="actions">
            <button
              onClick={s.refresh}
              className="icon"
              disabled={s.busy}
              aria-label="Refresh workspace"
            >
              <RefreshCw />
            </button>
            {actions && !writing && (
              <button
                className="primary"
                disabled={s.offline}
                onClick={() => setWriting(true)}
              >
                <Plus />
                New decision
              </button>
            )}
          </div>
        </div>
        {s.offline && (
          <p className="offline" role="alert">
            Connection lost. Shared actions are paused. Your draft stays here.{" "}
            <button onClick={s.refresh}>Reconnect</button>
          </p>
        )}
        {!s.data.sharing && page !== "Privacy" && (
          <button className="offline" onClick={() => go("Privacy")}>
            Agent sharing paused. Manage privacy
          </button>
        )}
        {writing ? (
          <section className="single">
            <Review session={s} onDone={() => go("Decisions")} />
          </section>
        ) : page === "Queue" ? (
          <div className={"split " + (detail ? "drill" : "")}>
            <section className="rail" aria-label="Open work">
              <div className="filters">
                {[
                  "All",
                  "Conflict",
                  "Review",
                  "Question",
                  ...(items.some((i) => i.kind === "Overlap")
                    ? ["Overlap"]
                    : []),
                ].map((k) => (
                  <button
                    key={k}
                    aria-pressed={filter === k}
                    onClick={() => {
                      setFilter(k);
                      setSelected(undefined);
                    }}
                  >
                    {k === "All" ? k : k + "s"}
                  </button>
                ))}
              </div>
              {visible.map((i) => {
                const Icon =
                  "t" in i
                    ? TriangleAlert
                    : "d" in i
                      ? FileCheck2
                      : MessageSquare;
                const title =
                  "t" in i
                    ? i.t.field + " in " + i.t.symbol
                    : "d" in i
                      ? i.d.title
                      : i.m.content;
                const by =
                  "t" in i ? i.t.owner : "d" in i ? i.d.author : i.m.sender;
                return (
                  <button
                    key={i.key}
                    className="row"
                    aria-current={i === current ? "true" : undefined}
                    onClick={() => pick(i.key)}
                  >
                    <span className={"kind " + i.kind}>
                      <Icon />
                      {i.kind}
                    </span>
                    <strong>{title}</strong>
                    <span className="meta">
                      <Person name={by} />
                      {"t" in i ? (
                        <span>{i.t.file.split("/").pop()}</span>
                      ) : "d" in i ? (
                        <span>Revision {i.d.revision}</span>
                      ) : (
                        <span>Awaiting reply</span>
                      )}
                    </span>
                  </button>
                );
              })}
              {!visible.length && (
                <p className="empty">Nothing waiting here.</p>
              )}
            </section>
            <article className="detail">
              <button className="back mobile" onClick={() => setDetail(false)}>
                <ArrowLeft />
                Queue
              </button>
              {current && "d" in current ? (
                <Review
                  key={current.d.id}
                  session={s}
                  decision={current.d}
                  onDone={() => go("Queue")}
                />
              ) : current && discussion ? (
                <Exchange
                  key={current.key}
                  s={s}
                  peer={discussion}
                  item={current}
                  done={() => go("Queue")}
                />
              ) : (
                <p className="empty">No open items in this view.</p>
              )}
            </article>
          </div>
        ) : page === "Privacy" ? (
          <Privacy s={s} />
        ) : page === "Dependency map" ? (
          <MapView s={s} open={(id) => go("Decisions", id)} />
        ) : page === "Activity" ? (
          <section className="single">
            {s.data.dismissed.length > 0 && (
              <section className="dismissed">
                <h2>Dismissed matches</h2>
                {s.data.dismissed.map((t) => (
                  <details key={t.task + "." + t.ownTask}>
                    <summary>
                      {t.owner} / {t.summary}
                    </summary>
                    <p>
                      {t.file} / {t.symbol}.{t.field}
                    </p>
                    <p>Hidden until either task changes.</p>
                  </details>
                ))}
              </section>
            )}
            <h2>Decision history</h2>
            {s.data.activity.map((a, i) => {
              const d = s.data.decisions.find((d) => d.id === a.id);
              return (
                <button
                  className="event"
                  key={i}
                  onClick={() => go("Decisions", a.id)}
                >
                  <Person name={a.user} />
                  <span>
                    {a.action.replaceAll("_", " ")}
                    <b>{d?.title ?? "Decision"}</b>
                  </span>
                  <time>{when(a.at)}</time>
                  <ArrowUpRight />
                </button>
              );
            })}
            {!s.data.activity.length && <p>No activity yet.</p>}
          </section>
        ) : (
          <>
            {page === "Search" && (
              <form className="search" onSubmit={find}>
                <input
                  autoFocus
                  name="query"
                  type="search"
                  placeholder="Search approved decisions, code or evidence"
                  aria-label="Search approved decisions"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button
                  disabled={s.busy || s.offline || !query.trim()}
                  className="primary"
                >
                  <Search />
                  Search
                </button>
              </form>
            )}
            {decisions.length ? (
              <div className={"split " + (detail ? "drill" : "")}>
                <section className="rail">
                  {decisions.map((d) => (
                    <button
                      className="row"
                      key={d.id}
                      aria-current={d === record ? "true" : undefined}
                      onClick={() => pick(d.id)}
                    >
                      <span className="kind">
                        <FileCheck2 />
                        {d.status.replaceAll("_", " ")}
                      </span>
                      <strong>{d.title}</strong>
                      <span className="meta">
                        {d.author} / Revision {d.revision}
                      </span>
                    </button>
                  ))}
                </section>
                <article className="detail">
                  <button
                    className="mobile back"
                    onClick={() => setDetail(false)}
                  >
                    <ArrowLeft />
                    Back
                  </button>
                  {record && (
                    <Review
                      key={record.id}
                      session={s}
                      decision={record}
                      onDone={() => go("Decisions")}
                    />
                  )}
                </article>
              </div>
            ) : (
              <p className="empty">
                {page === "Search"
                  ? search
                    ? "No approved results for " + search.term
                    : "Try a field name like userId or a component like Billing."
                  : "No decisions yet."}
              </p>
            )}
          </>
        )}
      </main>
    </>
  );
}
function Exchange({
  s,
  item,
  peer,
  done,
}: {
  s: Session;
  item: Exclude<Item, { kind: "Review" }>;
  peer: string;
  done: () => void;
}) {
  const [draft, setDraft] = useState("");
  const event = useRef(crypto.randomUUID());
  const blocked = s.offline || s.busy;
  const other = "t" in item ? item.t : undefined;
  const own =
    s.data.tasks.find((t) => t.task === other?.ownTask) ?? s.data.tasks[0];
  const history = s.data.history.filter(
    (m) => m.sender === peer || m.recipient === peer,
  );
  const removal = other?.action === "remove" ? other : own;
  const reader = removal === own ? other : own;
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!own || !draft.trim() || blocked) return;
    if (
      await s.change(
        {
          op: "send_message",
          recipient: peer,
          event: event.current,
          task: own.task,
          content: draft.trim(),
        },
        "Reply sent",
      )
    ) {
      setDraft("");
      event.current = crypto.randomUUID();
    }
  }
  return (
    <>
      {other && own && removal && reader ? (
        <>
          <div className="between">
            <span className={"kind " + item.kind}>
              <CircleAlert />
              {item.kind === "Conflict" ? "Interface conflict" : "Related work"}
            </span>
            <button
              type="button"
              className="subtle"
              disabled={blocked}
              onClick={async () => {
                if (
                  await s.change(
                    {
                      op: "dismiss_match",
                      task: own.task,
                      revision: own.revision,
                      other: other.task,
                      otherRevision: other.revision,
                    },
                    "Dismissed until the evidence changes",
                  )
                )
                  done();
              }}
            >
              Dismiss
            </button>
          </div>
          <h2>
            {item.kind === "Conflict" ? (
              <>
                {other.symbol}{" "}
                <span>
                  changes a field{" "}
                  {reader.owner === s.data.user
                    ? "you read"
                    : reader.owner + " reads"}
                </span>
              </>
            ) : (
              other.summary
            )}
          </h2>
          <div className="river">
            <svg
              viewBox="0 0 600 210"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {Array.from({ length: 22 }, (_, i) => (
                <path
                  key={i}
                  d={`M-10 ${92 + i * 6} C110 ${5 + i * 6} 155 ${20 + i * 4} 268 ${80 + i * 4} S451 ${230 - i * 6} 621 ${54 - i * 5}`}
                />
              ))}
            </svg>
            <div className="stream">
              <GitBranch />
              {other.symbol}
            </div>
            <div className="nodes">
              {[removal, reader].map((t) => (
                <div key={t.task} className="node">
                  <span>
                    <FileCode2 />
                    {t.file.split("/").pop()}
                  </span>
                  <code>
                    {t.action === "remove"
                      ? "- "
                      : t.action === "read"
                        ? "read "
                        : "+ "}
                    {t.field}
                  </code>
                  <small>
                    {t.owner} / {t.branch}
                  </small>
                </div>
              ))}
            </div>
            <div className="join">
              <i />
              <span>{item.kind === "Conflict" ? "!" : "+"}</span>
              <i />
            </div>
          </div>
          <div className="paths">
            {[removal, reader].map((t) => (
              <div key={t.task}>
                <span>
                  {t.action === "remove"
                    ? "Removes"
                    : t.action === "read"
                      ? "Reads"
                      : "Writes"}
                </span>
                <code>{t.file}</code>
              </div>
            ))}
          </div>
          <p className="summary">
            {item.kind === "Conflict" ? (
              <>
                Keep <code>{other.field}</code> available until {reader.owner}{" "}
                migrates the reader. Confirm the change before merging.
              </>
            ) : (
              <>Check whether the two branches can ship independently.</>
            )}
          </p>
        </>
      ) : (
        <>
          <span className="kind Question">
            <MessageSquare />
            Question
          </span>
          <h2>Conversation with {peer}</h2>
        </>
      )}
      <div className="thread">
        <div className="between">
          <h3>{other ? "Conversation with " + peer : "Messages"}</h3>
          {"m" in item && (
            <button
              disabled={blocked}
              className="subtle"
              onClick={async () => {
                if (
                  await s.change(
                    { op: "acknowledge", event: item.m.event, sender: peer },
                    "Acknowledged",
                  )
                )
                  done();
              }}
            >
              <Check />
              Acknowledge
            </button>
          )}
        </div>
        {history
          .slice()
          .reverse()
          .map((m) => (
            <div key={m.sender + m.event} className="message">
              <Person name={m.sender} />
              <p>{m.content}</p>
              <small>{m.status}</small>
            </div>
          ))}
        {!history.length && <p>Ask {peer} about the change.</p>}
        {own ? (
          <form onSubmit={send} className="compose">
            <input
              name="reply"
              aria-label={"Reply to " + peer}
              value={draft}
              maxLength={500}
              onChange={(e) => {
                setDraft(e.target.value);
                event.current = crypto.randomUUID();
              }}
              placeholder={"Reply to " + peer + "..."}
            />
            <button
              className="primary"
              aria-label="Send reply"
              disabled={!draft.trim() || blocked}
            >
              <Send />
            </button>
          </form>
        ) : (
          <p>Register a task from your coding session to reply.</p>
        )}
      </div>
    </>
  );
}
function Privacy({ s }: { s: Session }) {
  const [summary, setSummary] = useState(s.data.summary);
  const [share, setShare] = useState(s.data.sharing);
  return (
    <form
      className="single privacy"
      onSubmit={(e) => {
        e.preventDefault();
        void s.change(
          {
            op: "preferences",
            summary: summary.trim(),
            sharing: share,
            ...(s.data.tasks[0]
              ? {
                  task: s.data.tasks[0].task,
                  revision: s.data.tasks[0].revision,
                }
              : {}),
          },
          "Sharing preferences saved",
        );
      }}
    >
      <ShieldCheck />
      <h2>What your agent shares</h2>
      <p>
        {s.data.user} in {s.data.project} /{" "}
        {s.offline ? "Offline" : "Connected"}
      </p>
      <label>
        Task summary
        <textarea
          name="summary"
          value={summary}
          maxLength={500}
          onChange={(e) => setSummary(e.target.value)}
          required
        />
      </label>
      <h3>Project preview</h3>
      <div className="sample">
        <Person name={s.data.user} />
        <p>{summary}</p>
        <code>{s.data.tasks[0]?.file}</code>
      </div>
      <label className="toggle">
        <input
          type="checkbox"
          name="sharing"
          checked={share}
          onChange={(e) => setShare(e.target.checked)}
        />
        Allow my agent to share new work and messages
      </label>
      <p>
        Pausing keeps past activity visible. You can still review decisions and
        send replies from this dashboard.
      </p>
      <button
        className="primary"
        disabled={s.offline || s.busy || !summary.trim()}
      >
        Save preferences
        <ArrowRight />
      </button>
    </form>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
