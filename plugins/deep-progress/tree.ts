import type { Entry, Report } from "./schema";
import type { Strings } from "./strings";

// A manual stop predating the parent's latest task belongs in history: a turn the parent
// spent on a child's report does not move that line. Errors and outstanding questions stay
// visible regardless of age. An archived thread shows only while it still runs or asks.
function current(row: Entry, root: Entry) {
  if (row.id === root.id) return true;
  if (row.archived)
    return row.state === "working" || row.state === "queued" || (row.state === "waiting" && !row.questions.length);
  return (
    (row.stale || !["finished", "idle", "unknown"].includes(row.state)) &&
    !(row.state === "stopped" && row.last < (root.workStart ?? root.start ?? 0))
  );
}

export function layout(rows: Entry[]) {
  const [root] = rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string, Entry[]>();
  const visible = new Set([root.id]);
  for (const row of rows.slice(1)) {
    const parent = row.parent && byId.has(row.parent) ? row.parent : root.id;
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
    if (!current(row, root)) continue;
    let node: Entry | undefined = row;
    while (node && !visible.has(node.id)) {
      visible.add(node.id);
      node = byId.get(node.parent ?? "");
    }
  }
  const seen = new Set<string>();
  const branch: { row: Entry; depth: number }[] = [];
  function visit(row: Entry, depth: number) {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    branch.push({ row, depth });
    for (const child of children.get(row.id) ?? []) visit(child, depth + 1);
  }
  visit(root, 0);
  for (const row of rows) visit(row, 1);
  return {
    main: branch.filter(({ row }) => visible.has(row.id)),
    history: branch.filter(({ row }) => !visible.has(row.id)),
    byId,
  };
}

export function overview(data: Report, t: Strings) {
  const rows = data.rows.filter((row) => current(row, data.rows[0]));
  const count = (state: Entry["state"]) => rows.filter((row) => row.state === state).length;
  const working = count("working"),
    waiting = count("waiting"),
    failed = count("failed"),
    queued = count("queued");
  const stopped = count("stopped");
  const counts = [
    waiting && t.overview.waiting(waiting),
    failed && t.overview.failed(failed),
    working && t.overview.working(working),
    queued && t.overview.queued(queued),
    stopped && t.overview.stopped(stopped),
  ].filter(Boolean);
  const incomplete = data.missing || data.pending || rows.some((row) => row.stale);
  const errors = rows.filter((row) => row.state === "failed");
  const commonFailure =
    !incomplete &&
    failed > 1 &&
    errors.every(
      (r) => r.reason === errors[0].reason && Math.floor(r.last / 60_000) === Math.floor(errors[0].last / 60_000),
    )
      ? errors[0]
      : null;
  const active = rows.filter((row) => row.state === "working");
  const estimate =
    !incomplete &&
    !waiting &&
    !failed &&
    !queued &&
    !stopped &&
    working > 1 &&
    active.every((row) => row.estimate && row.estimate.at > data.at)
      ? Math.max(...active.map((row) => row.estimate!.at))
      : null;
  return {
    title: counts.join("     ") || (incomplete ? t.overview.incomplete : t.overview.quiet),
    commonFailure,
    estimate,
  };
}
