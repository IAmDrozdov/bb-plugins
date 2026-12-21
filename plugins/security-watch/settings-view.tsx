// The plugin's settings section: the folders, their checks, adding a folder, and what to do with a finding.
import { experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn, formatHomePathForDisplay } from "@/lib/utils";
import { rpcContract, type SettingsView, type Target } from "./contract";
import { CHECKS, FIX_MODES, type CheckId, type FixMode } from "./model";
import { AnimatedHeight } from "./motion";
import { CHECK_NAMES, MODES } from "./text";
import { Card, Confirm, FOCUS, message, MOTION, Pill, Problem, Quiet } from "./ui";

/** What stops when a folder leaves the list, beyond the checks of its files. */
const lostWith = (target: Target) => [target.checks.includes("server") ? "проверки живого сервера" : "", target.fixable ? "исправления" : ""].filter(Boolean).join(" и ");

/** Which of the folders the engine can fix, in words. */
function whatIsFixed({ targets, engineError }: SettingsView): string {
  if (engineError !== null) return "Движок не ответил, поэтому неизвестно, какие папки он умеет исправлять.";
  const names = targets.filter((target) => target.fixable).map((target) => target.name);
  if (names.length === 0) return "Исправлять движок не умеет ни одну из этих папок, он о них только сообщает.";
  return names.length === targets.length ? "Исправлять движок умеет все эти папки." : `Исправляет движок только ${names.join(", ")}. По остальным папкам он сообщает.`;
}

function Modes({ mode, note }: { mode: FixMode | null; note: string }) {
  const set = useRpcMutation({
    contract: rpcContract,
    method: "fix_mode_set",
    optimistic: (input, cache) => cache.update("settings_get", null, (current) => ({ ...current, fixMode: input.mode })),
  });
  const [asking, setAsking] = useState(false);
  const choose = (next: FixMode) => void set.mutate({ mode: next }).catch(() => {});
  return (
    <section aria-label="Что делать с находками">
      <h3 className="px-1 pb-2 text-sm font-medium">Что делать с находками</h3>
      <Card>
        <div role="radiogroup" aria-label="Что делать с находками" className="divide-y divide-border/60">
          {FIX_MODES.map((each) => (
            <button
              key={each}
              type="button"
              role="radio"
              aria-checked={each === mode}
              onClick={() => {
                if (each === mode) return;
                if (each === "auto") setAsking(true);
                else choose(each);
              }}
              className={cn("flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-state-hover @2xl:px-5", FOCUS)}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{MODES[each].title}</span>
                <span className="block text-sm leading-5 text-muted-foreground">{MODES[each].text}</span>
              </span>
              <Icon name="Check" aria-hidden className={cn("size-4 shrink-0 text-timeline-accent transition-opacity", MOTION, each === mode ? "opacity-100" : "opacity-0")} />
            </button>
          ))}
        </div>
      </Card>
      <p className="px-1 pt-2 text-xs leading-5 text-muted-foreground">{note}</p>
      {mode !== null ? null : <Problem className="px-1 pt-1">В config.json режим, которого плагин не знает. Выбери один из трёх.</Problem>}
      {set.error === null ? null : <Problem className="px-1 pt-1">{message(set.error)}</Problem>}
      <Confirm
        open={asking}
        title="Выкатывать без вопроса?"
        text="Исправления будут уходить на живой сервер сами, днём и ночью. Ход каждого виден в прогоне, который его нашёл."
        action="Включить"
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          choose("auto");
        }}
      />
    </section>
  );
}

function TargetRow({ target, engineError }: { target: Target; engineError: string | null }) {
  const update = useRpcMutation({
    contract: rpcContract,
    method: "target_update",
    optimistic: (input, cache) =>
      cache.update("settings_get", null, (current) => ({
        ...current,
        targets: current.targets.map((each) => (each.id === input.id ? { ...each, enabled: input.enabled ?? each.enabled, checks: input.checks ?? each.checks } : each)),
      })),
  });
  const remove = useRpcMutation({ contract: rpcContract, method: "target_remove" });
  const [expanded, setExpanded] = useState(false);
  const [removing, setRemoving] = useState(false);
  const save = (next: { enabled?: boolean; checks?: CheckId[] }) => void update.mutate({ id: target.id, ...next }).catch(() => {});
  const offered = CHECKS.filter((check) => check !== "server" || target.serverCapable || target.checks.includes("server"));
  const error = update.error ?? remove.error;
  const lost = lostWith(target);
  return (
    <li className="px-4 py-3.5 @2xl:px-5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span className="break-all">{target.name}</span>
            {target.exists ? null : <Pill tone="bad">Папки нет</Pill>}
          </p>
          <p className="break-all font-mono text-xs leading-5 text-muted-foreground">{formatHomePathForDisplay(target.path)}</p>
        </div>
        <Switch size="default" aria-label={`Проверять «${target.name}»`} checked={target.enabled} onCheckedChange={(enabled) => save({ enabled })} />
      </div>
      <button type="button" aria-expanded={expanded} aria-label={`Проверки «${target.name}»`} onClick={() => setExpanded(!expanded)}
        className={cn("flex w-full items-center gap-2 rounded-md py-2 text-sm text-muted-foreground hover:text-foreground pointer-coarse:min-h-11", FOCUS)}>
        Проверки
        <span className="ml-auto tabular-nums">{target.checks.length} из {offered.length}</span>
        <Icon name="ChevronRight" aria-hidden className={cn("size-3.5 transition-transform", MOTION, expanded && "rotate-90")} />
      </button>
      <AnimatedHeight collapsed={!expanded}>
        <div role="group" aria-label={`Что проверять в «${target.name}»`} className="divide-y divide-border/60 border-t border-border/60">
          {offered.map((check) => {
            const on = target.checks.includes(check);
            const only = on && target.checks.length === 1;
            return (
              <button
                key={check}
                type="button"
                aria-pressed={on}
                disabled={!target.enabled || only || update.isPending}
                title={only ? "Нужна хотя бы одна проверка" : CHECK_NAMES[check].text}
                onClick={() => save({ checks: on ? target.checks.filter((each) => each !== check) : [...target.checks, check] })}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 py-2 text-sm disabled:cursor-default pointer-coarse:min-h-11",
                  FOCUS, !target.enabled && "opacity-60",
                )}
              >
                {CHECK_NAMES[check].title}
                {on && <Icon name="Check" aria-hidden className="size-4 text-timeline-accent" />}
              </button>
            );
          })}
          <div className="pt-2">
            <Button type="button" variant="ghost" size="sm" aria-label={`Убрать «${target.name}» из списка`}
              className="text-destructive-text pointer-coarse:min-h-11" onClick={() => setRemoving(true)}>
              <Icon name="Trash2" aria-hidden className="size-4" />Убрать из списка…
            </Button>
          </div>
        </div>
      </AnimatedHeight>
      {error === null ? null : <Problem className="pt-2">{message(error)}</Problem>}
      {engineError !== null && target.checks.includes("server") && !target.serverCapable ? <p className="pt-2 text-xs leading-5 text-muted-foreground">Движок не ответил, поэтому неизвестно, умеет ли он проверять этот сервер.</p> : null}
      <Confirm
        open={removing}
        destructive
        title={`Убрать «${target.name}» из списка?`}
        text={`${lost === "" ? "Проверок этой папки больше не будет." : `Вместе с ней прекратятся ${lost}.`} Сама папка не изменится, прошлые прогоны останутся.`}
        action="Убрать"
        onClose={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          void remove.mutate({ id: target.id }).catch(() => {});
        }}
      />
    </li>
  );
}

function AddFolder() {
  const add = useRpcMutation({ contract: rpcContract, method: "target_add" });
  const { data } = useRpcQuery({ contract: rpcContract, method: "suggestions", input: null });
  const [path, setPath] = useState("");
  const submit = (next: string) =>
    void add.mutate({ path: next }).then(
      () => setPath(""),
      () => {},
    );
  const folders = data?.folders ?? [];
  return (
    <section aria-label="Добавить папку">
      <h3 className="px-1 pb-2 text-sm font-medium">Добавить папку</h3>
      <Card>
        <form
          className="flex flex-wrap items-center gap-2 px-4 py-3 @2xl:px-5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (path.trim() !== "") submit(path.trim());
          }}
        >
          <Input value={path} onChange={(event) => setPath(event.target.value)} aria-label="Путь к папке" placeholder="~/work/shop" spellCheck={false} autoCapitalize="off" autoCorrect="off" className="h-9 min-w-0 flex-1 basis-52 font-mono text-[13px] pointer-coarse:h-11" />
          <Button type="submit" variant="secondary" disabled={path.trim() === "" || add.isPending} className="pointer-coarse:h-11">
            Добавить
          </Button>
          {add.error === null ? null : <Problem className="basis-full">{message(add.error)}</Problem>}
        </form>
        {folders.length === 0 ? null : (
          <div className="border-t border-border/60 px-2 py-2 @2xl:px-3">
            <p className="px-2 pb-1 text-xs text-muted-foreground">Папки проектов bb</p>
            <AnimatedHeight>
              <ul>
                {folders.map((folder) => (
                  <li key={folder.path}>
                    <button type="button" disabled={add.isPending} onClick={() => submit(folder.path)} className={cn("flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-state-hover disabled:opacity-50 pointer-coarse:min-h-11", FOCUS)}>
                      <Icon name="Plus" aria-hidden className="size-4 shrink-0 text-timeline-accent" />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="break-words">{folder.name}</span> <span className="break-all font-mono text-xs text-muted-foreground">{formatHomePathForDisplay(folder.path)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </AnimatedHeight>
          </div>
        )}
      </Card>
    </section>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="break-words rounded-xl bg-attention/15 px-4 py-3 text-sm leading-5">{children}</p>;

export function SettingsSection() {
  const { data, error } = useRpcQuery({ contract: rpcContract, method: "settings_get", input: null });
  if (data === undefined) return error === null ? <Quiet>Загружаю список…</Quiet> : <Problem>{message(error)}</Problem>;
  if (!data.ready) return <Note>Плагин ещё не настроен. Заполни выше «Репозиторий движка» и «Папка записей»: без них ему нечего показать.</Note>;
  if (data.error !== null) return <Problem>{data.error}</Problem>;
  return (
    <div className="@container flex flex-col gap-6">
      {data.engineError === null ? null : <Note>{data.engineError}</Note>}
      <section aria-label="Папки">
        <h3 className="px-1 pb-2 text-sm font-medium">Папки</h3>
        <Card>
          <AnimatedHeight>
            {data.targets.length === 0 ? (
              <Quiet>Список пуст: проверять нечего. Добавь папку ниже.</Quiet>
            ) : (
              <ul className="divide-y divide-border/60">
                {data.targets.map((target) => (
                  <TargetRow key={target.id} target={target} engineError={data.engineError} />
                ))}
              </ul>
            )}
          </AnimatedHeight>
        </Card>
        <p className="px-1 pt-2 text-xs leading-5 text-muted-foreground">
          {CHECKS.map((check) => `${CHECK_NAMES[check].title}: ${CHECK_NAMES[check].text}`).join(". ")}.
          {data.stored || data.targets.length === 0 ? "" : " Список ещё не сохранён: так движок начнёт, если ничего не менять."}
        </p>
      </section>
      <AddFolder />
      <Modes mode={data.fixMode} note={whatIsFixed(data)} />
    </div>
  );
}
