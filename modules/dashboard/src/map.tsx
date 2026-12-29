import { useState } from "react";
import { ArrowUpRight, GitBranch, Users, Waypoints } from "lucide-react";
import { impacts, type Impact, type Session } from "./api.js";
export function MapView({
  s,
  open,
}: {
  s: Session;
  open: (id: string) => void;
}) {
  const [who, setWho] = useState(s.data.user);
  const [report, setReport] = useState<Impact[]>();
  const decisions = s.data.decisions.filter((d) => d.status === "approved");
  const components = [...new Set(decisions.flatMap((d) => d.components))];
  async function simulate() {
    const result = await s.query(
      { op: "simulate_absence", user: who },
      impacts,
    );
    setReport(result?.impacts);
  }
  return (
    <section className="single network">
      <div className="between">
        <h2>Component ownership</h2>
        <span>Approved decisions only</span>
      </div>
      <div className="simulation">
        <label>
          Simulate absence
          <select
            name="person"
            value={who}
            onChange={(e) => {
              setWho(e.target.value);
              setReport(undefined);
            }}
          >
            {s.data.peers.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </label>
        <button
          className="primary"
          disabled={s.busy || s.offline}
          onClick={simulate}
        >
          Run simulation
        </button>
        {report && (
          <button className="secondary" onClick={() => setReport(undefined)}>
            Reset
          </button>
        )}
      </div>
      {report && (
        <p role="status">
          {report.length} affected components without {who}. Access is
          unchanged.
        </p>
      )}
      {!components.length && (
        <p>Approve a decision with components to see ownership.</p>
      )}
      {components.map((name) => {
        const linked = decisions.filter((d) => d.components.includes(name));
        const impact = report?.find((i) => i.component === name);
        const people =
          impact?.remaining ??
          [...new Set(linked.flatMap((d) => d.maintainers))].filter((user) =>
            s.data.peers.includes(user),
          );
        return (
          <div key={name} className={"branch " + (impact ? "affected" : "")}>
            <div>
              <h3>
                <Waypoints />
                {name}
              </h3>
              <span>
                <Users />
                {people.join(", ") || "Unassigned"}
              </span>
            </div>
            <div className="links">
              {linked.map((d) => (
                <button key={d.id} onClick={() => open(d.id)}>
                  <GitBranch />
                  {d.title}
                  <ArrowUpRight />
                </button>
              ))}
            </div>
            {impact && (
              <p>
                <b>{impact.risk}</b> {impact.transfer}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}
