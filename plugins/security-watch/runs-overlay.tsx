// The audit's runs inside bb's own list of an automation's runs. Nothing is mounted on other pages.
import { experimental_usePluginId as usePluginId, experimental_useRpcQuery as useRpcQuery, useBbContext, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { Component, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { hidingRule, keepPlaces, type Place } from "./attach";
import { MAX_RUNS, rpcContract } from "./contract";
import type { FixSummary, RunSummary } from "./model";
import { RunRow } from "./run-row";
import { rowText } from "./verdict";

export function RunsOverlay() {
  const { experimental_pluginPanel: panel } = useBbContext();
  const [projectId, automationId] = panel?.pluginId === "automations" ? panel.subPath.split("/").filter(Boolean) : [];
  // Another automation starts afresh: nothing opened, nothing attached.
  return automationId === undefined ? null : <RunsOfAutomation key={`${projectId}/${automationId}`} />;
}

function RunsOfAutomation() {
  const pluginId = usePluginId();
  const [places, setPlaces] = useState<Place[]>([]);
  useLayoutEffect(() => {
    let mounting = true;
    // Later calls come from the DOM observer: drawn at once, the plain text does not flash.
    const stop = keepPlaces(document.body, pluginId, (next) => (mounting ? setPlaces(next) : flushSync(() => setPlaces(next))));
    mounting = false;
    return stop;
  }, [pluginId]);
  return places.length === 0 ? null : <Rows places={places} />;
}

type Runs = PluginRpcResult<(typeof rpcContract)["runs"]>;
export interface Row {
  run: RunSummary;
  fixes: FixSummary[];
  /** Fixes of audits that bb's list does not have. */
  guests: FixSummary[];
}
const NONE: FixSummary[] = [];

/** The rows, newest first. The guests go to the newest finished one: the row of a run that goes is gone in a minute. */
function withGuests({ runs, running, elsewhere }: Runs): Row[] {
  const rows: Row[] = runs.map((row) => ({ ...row, guests: NONE }));
  if (running !== null && !rows.some(({ run }) => run.id === running.id)) rows.unshift({ run: running, fixes: NONE, guests: NONE });
  const host = rows.find(({ run }) => run.state !== "running") ?? rows[0];
  if (host !== undefined) host.guests = elsewhere;
  return rows;
}

function Rows({ places }: { places: Place[] }) {
  const ids = useMemo(() => [...new Set(places.flatMap(({ id }) => id ?? []))].sort().reverse().slice(0, MAX_RUNS), [places]);
  const { data } = useRpcQuery({ contract: rpcContract, method: "runs", input: { ids } });
  // A longer list is another read: what is known stays until it lands.
  const last = useRef<Runs | undefined>(undefined);
  if (data !== undefined) last.current = data;
  const shown = last.current;

  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const choose = (id: string, open: boolean) => setChosen((before) => new Map(before).set(id, open));
  /** The newest run that needs a look is open from the start, and stays so when it needs none any more. */
  const rows = useMemo(() => (shown === undefined ? [] : withGuests(shown)), [shown]);
  const newest = rows.find(({ run, fixes, guests }) => rowText(run, [...guests, ...fixes]).attention)?.run.id;
  if (newest !== undefined && !chosen.has(newest)) choose(newest, true);

  return places.map(({ key, id, host }) => {
    const row = rows.find(({ run }) => (id === null ? run.state === "running" : run.id === id));
    // No record, no view: bb's own text stays.
    if (row === undefined) return null;
    const { run, fixes, guests } = row;
    return (
      <Guard key={key}>
        {createPortal(
          <>
            <style>{hidingRule(key)}</style>
            <RunRow run={run} fixes={fixes} guests={guests} open={chosen.get(run.id) ?? false} onToggle={(open) => choose(run.id, open)} />
          </>,
          host,
        )}
      </Guard>
    );
  });
}

/** A row that breaks takes its hiding rule with it, so bb's text is back; the other rows go on. */
class Guard extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? null : this.props.children;
  }
}
