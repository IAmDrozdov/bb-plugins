// «Диск»: who takes the disk, and a cleanup that lists every item with its reason before anything is deleted.
import { useEffect, useMemo, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { areaBytes, formatBytes, type Category, type DiskItem, type Group } from "./disk-model";
import { message, useLoad } from "./live";
import { Fold, Placeholder, Problem, Section, Segmented, useStored } from "./section";
import type { DiskView, rpcContract } from "./server";

const TABS: { title: string; category: Category | null }[] = [
  { title: "Обзор", category: null },
  { title: "Ворктри", category: "worktree" },
  { title: "Docker", category: "docker" },
  { title: "Кэши", category: "cache" },
];
/** Also in disk.ts: a cleanup acts only on a scan this fresh. */
const MAX_SCAN_AGE_MS = 60 * 60_000;
/** Also in server.ts: the most items one cleanup takes. */
const MAX_ITEMS = 500;
const GROUP_COLOR: Record<Group, string> = {
  safe: "bg-emerald-500",
  ask: "bg-amber-500",
  keep: "bg-muted-foreground/40",
  protected: "bg-blue-500",
};
const GROUP_LABEL: Record<Group, string> = {
  safe: "Безопасно",
  ask: "Спросить",
  keep: "Не трогаем",
  protected: "Защищено",
};
const ORDER: Group[] = ["safe", "ask", "keep", "protected"];
const clock = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const motion = "duration-[350ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none";

function count(n: number, one: string, few: string, many: string) {
  const tens = n % 100;
  const ones = n % 10;
  const word = tens >= 11 && tens <= 14 ? many : ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many;
  return `${n} ${word}`;
}
const objects = (n: number) => count(n, "объект", "объекта", "объектов");

function note(data: DiskView | null): string | null {
  if (data === null) return null;
  if (data.busy?.kind === "scan") return "Сканирую диск… обычно 2–5 минут";
  if (data.busy?.kind === "clean") return `Чищу: ${objects(data.busy.count)}…`;
  if (data.scan === null) return "Ещё не сканировалось";
  const parts = [`обновлено в ${clock.format(data.scan.scannedAt)}`];
  if (data.scan.disk) parts.unshift(`занято ${formatBytes(data.scan.disk.used)} из ${formatBytes(data.scan.disk.total)}`);
  return parts.join(" · ");
}

/** The whole disk as one bar: what the scan sorted, the rest, and free space. */
function DiskBar({ data }: { data: NonNullable<DiskView["scan"]> }) {
  if (data.disk === null) return null;
  const sum = (category: Category) => data.areas.filter((area) => area.category === category).reduce((total, area) => total + areaBytes(area), 0);
  const parts = [
    { label: "Сессии и телеметрия", bytes: sum("protected"), color: "bg-blue-500" },
    { label: "Ворктри", bytes: sum("worktree"), color: "bg-orange-500" },
    { label: "Docker", bytes: sum("docker"), color: "bg-violet-500" },
    { label: "Кэши", bytes: sum("cache"), color: "bg-amber-400" },
  ];
  const sorted = parts.reduce((total, part) => total + part.bytes, 0);
  parts.push({ label: "Остальное", bytes: Math.max(0, data.disk.used - sorted), color: "bg-muted-foreground/40" });
  parts.push({ label: "Свободно", bytes: data.disk.free, color: "bg-transparent" });
  const total = parts.reduce((all, part) => all + part.bytes, 0) || 1;
  return (
    <figure className="flex flex-col gap-2" aria-label="Диск целиком">
      <div className="flex h-3 overflow-hidden rounded-full border border-border/60 bg-muted/40">
        {parts.map((part) => (
          <span
            key={part.label}
            title={`${part.label}: ${formatBytes(part.bytes)}`}
            style={{ width: `${(part.bytes / total) * 100}%` }}
            className={cn("h-full transition-[width]", motion, part.color)}
          />
        ))}
      </div>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {parts.map((part) => (
          <span key={part.label} className="inline-flex items-center gap-1.5">
            <i className={cn("inline-block size-2 rounded-sm", part.color, part.label === "Свободно" && "border border-border")} />
            {part.label} · {formatBytes(part.bytes)}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {ORDER.map((group) => (
        <span key={group} className="inline-flex items-center gap-1.5">
          <i className={cn("inline-block size-2 rounded-sm", GROUP_COLOR[group])} />
          {GROUP_LABEL[group]}
        </span>
      ))}
    </div>
  );
}

/** «Кто что занимает»: one row per area, its bar split by group, one scale for all rows. */
function Areas({ data }: { data: NonNullable<DiskView["scan"]> }) {
  const rows = data.areas.filter((area) => areaBytes(area) > 0).slice(0, 16);
  const max = Math.max(1, ...rows.map(areaBytes));
  return (
    <div className="flex flex-col gap-2" aria-label="Кто что занимает">
      {rows.map((area) => (
        <div key={area.id} className="today-area grid grid-cols-[minmax(0,13rem)_1fr_4.5rem] items-center gap-3 text-sm">
          <span className="truncate" title={area.title}>
            {area.title}
          </span>
          <span className="flex h-2 overflow-hidden rounded-full bg-muted/60">
            {ORDER.map((group) =>
              area[group] > 0 ? (
                <span
                  key={group}
                  title={`${GROUP_LABEL[group]}: ${formatBytes(area[group])}`}
                  style={{ width: `${(area[group] / max) * 100}%` }}
                  className={cn("h-full transition-[width]", motion, GROUP_COLOR[group])}
                />
              ) : null,
            )}
          </span>
          <span className="text-right tabular-nums text-muted-foreground">{formatBytes(areaBytes(area))}</span>
        </div>
      ))}
      <Legend />
    </div>
  );
}

function Growth({ history }: { history: DiskView["history"] }) {
  const first = history[0];
  const last = history[history.length - 1];
  if (first === undefined || last === undefined || history.length < 2) return null;
  const delta = last.used - first.used;
  return (
    <p className="text-xs text-muted-foreground">
      С {date.format(first.at)}: {delta >= 0 ? "+" : "−"}
      {formatBytes(Math.abs(delta))} занятого места ({count(history.length, "скан", "скана", "сканов")})
    </p>
  );
}

function Badge({ group }: { group: Group }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      <i className={cn("inline-block size-1.5 rounded-full", GROUP_COLOR[group])} />
      {GROUP_LABEL[group]}
    </span>
  );
}

function ItemRow({ item, control }: { item: DiskItem; control?: React.ReactNode }) {
  return (
    <li className="today-disk-item flex items-start gap-3 py-2 text-sm">
      {control}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{item.title}</span>
          <Badge group={item.group} />
        </div>
        {item.detail ? <p className="truncate text-xs text-muted-foreground">{item.detail}</p> : null}
        <p className="text-xs leading-5 text-muted-foreground">{item.reasons.join(" · ")}</p>
      </div>
      <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(item.bytes)}</span>
    </li>
  );
}

function CategoryList({ items }: { items: DiskItem[] }) {
  if (items.length === 0) return <Placeholder>Здесь ничего не нашлось.</Placeholder>;
  const sorted = [...items].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || b.bytes - a.bytes);
  return (
    <ul className="max-h-[28rem] divide-y divide-border/60 overflow-y-auto pr-1">
      {sorted.map((item) => (
        <ItemRow key={item.id} item={item} />
      ))}
    </ul>
  );
}

/** A chevron that unfolds `children` with the card's height animation. */
function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="inline-flex items-center gap-1.5 self-start rounded-md text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon name="ChevronRight" className={cn("size-3.5 shrink-0 transition-transform", motion, open && "rotate-90")} />
        {label}
      </button>
      <Fold open={open}>{children}</Fold>
    </div>
  );
}

const KINDS: [string, string][] = [
  ["wt:", "Ворктри"],
  ["prune:", "Записи удалённых ворктри"],
  ["stand:", "Стенды"],
  ["ctr:", "Контейнеры"],
  ["vol:", "Тома"],
  ["img:", "Образы"],
  ["docker:", "Docker"],
  ["cache:", "Кэши"],
];
const kindOf = (id: string) => KINDS.find(([prefix]) => id.startsWith(prefix))?.[1] ?? "Другое";

/** The last cleanup: what went, what was refused and why. */
function LastClean({ last }: { last: NonNullable<DiskView["lastClean"]> }) {
  const removed = last.results.filter((result) => result.outcome === "removed");
  const other = last.results.filter((result) => result.outcome !== "removed");
  const freed = removed.reduce((sum, result) => sum + result.bytes, 0);
  const groups = new Map<string, typeof removed>();
  for (const result of removed) groups.set(kindOf(result.id), [...(groups.get(kindOf(result.id)) ?? []), result]);
  const issues = (
    <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
      {other.map((result) => (
        <li key={result.id}>
          <span className={result.outcome === "failed" ? "text-destructive" : "text-amber-600 dark:text-amber-400"}>
            {result.outcome === "failed" ? "Ошибка" : "Не тронуто"}
          </span>{" "}
          · {result.title}: {result.message}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 px-4 py-3 text-sm" aria-label="Последняя очистка">
      <p>
        Очистка {date.format(last.at)}: удалено {objects(removed.length)}
        {freed > 0 ? ` (до ${formatBytes(freed)})` : ""}
        {other.length > 0 ? `, не удалено ${objects(other.length)}` : ""}.
      </p>
      {other.length > 3 ? (
        <Disclosure label={`Ошибки и пропуски (${other.length})`}>{issues}</Disclosure>
      ) : other.length ? issues : null}
      {removed.length > 0 ? (
        <Disclosure label={`Что удалено: ${objects(removed.length)}`}>
          <div className="flex flex-col gap-3 pt-2 text-xs">
            {[...groups].map(([kind, results]) => (
              <section key={kind} aria-label={`Удалено: ${kind}`}>
                <p className="font-medium">
                  {kind} · {results.length} · {formatBytes(results.reduce((sum, result) => sum + result.bytes, 0))}
                </p>
                <ul className="text-muted-foreground">
                  {results.map((result) => (
                    <li key={result.id} className="flex gap-3">
                      <span className="min-w-0 flex-1 sm:truncate">{result.title}</span>
                      <span className="shrink-0 tabular-nums">{formatBytes(result.bytes)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

function Cleanup({
  data,
  onClose,
  onStart,
}: {
  data: NonNullable<DiskView["scan"]>;
  onClose: () => void;
  onStart: (ids: string[], scannedAt: number) => Promise<void>;
}) {
  const safe = useMemo(() => data.items.filter((item) => item.group === "safe" && item.action !== null), [data]);
  const ask = useMemo(() => data.items.filter((item) => item.group === "ask" && item.action !== null), [data]);
  const locked = useMemo(() => data.items.filter((item) => item.group === "keep" || item.group === "protected"), [data]);
  const [chosen, setChosen] = useState(() => new Set(safe.map((item) => item.id)));
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);
  // A new scan brings new items: the choice starts again from its safe ones.
  useEffect(() => {
    setChosen(new Set(safe.map((item) => item.id)));
    setConfirming(false);
    // Only a new scan resets the choice, not a reread of the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.scannedAt]);
  const stale = Date.now() - data.scannedAt > MAX_SCAN_AGE_MS;
  const tooMany = chosen.size > MAX_ITEMS;
  const picked = [...safe, ...ask].filter((item) => chosen.has(item.id));
  const bytes = picked.reduce((sum, item) => sum + item.bytes, 0);
  const toggle = (id: string, on: boolean) =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const group = (title: string, items: DiskItem[], hint: string) =>
    items.length === 0 ? null : (
      <section aria-label={title} className="flex flex-col">
        <h3 className="text-sm font-semibold">
          {title} <span className="font-normal text-muted-foreground">· {hint}</span>
        </h3>
        <ul className="max-h-80 divide-y divide-border/60 overflow-y-auto pr-1">
          {items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              control={
                <Checkbox
                  className="mt-0.5"
                  aria-label={`Удалить «${item.title}»`}
                  checked={chosen.has(item.id)}
                  disabled={confirming || starting}
                  onCheckedChange={(value) => toggle(item.id, value === true)}
                />
              }
            />
          ))}
        </ul>
      </section>
    );
  return (
    <div className="today-cleanup flex flex-col gap-4 rounded-xl border border-border/60 bg-muted/20 p-4" aria-label="Очистка">
      {stale ? <Problem>Скан старше часа. Нажмите «Обновить», потом выбирайте.</Problem> : null}
      {tooMany ? <Problem>За один раз можно удалить не больше {MAX_ITEMS} объектов: снимите часть галочек.</Problem> : null}
      {group("Безопасно", safe, "отмечено заранее")}
      {group("Спросить", ask, "без галочки, решаете вы")}
      {locked.length > 0 ? (
        <div className="text-sm">
          <Disclosure label={`Защищено и не трогаем: ${objects(locked.length)}, ${formatBytes(locked.reduce((sum, item) => sum + item.bytes, 0))} — выбрать нельзя`}>
            <ul className="max-h-60 divide-y divide-border/60 overflow-y-auto pr-1">
              {locked.map((item) => (
                <ItemRow key={item.id} item={item} />
              ))}
            </ul>
          </Disclosure>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 border-t border-border/60 pt-3">
        <p className="min-w-0 flex-1 max-sm:basis-full text-xs leading-5 text-muted-foreground">
          {confirming
            ? `Удалить ${objects(picked.length)} (до ${formatBytes(bytes)})? Перед удалением машина проверит каждый заново. Ворктри уходят через git worktree remove, ветки остаются; --force только у проверенных ворктри с подмодулями.`
            : `Выбрано ${objects(picked.length)} · до ${formatBytes(bytes)}`}
        </p>
        {confirming ? (
          <>
            <Button variant="ghost" size="sm" disabled={starting} onClick={() => setConfirming(false)}>
              Отмена
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={starting}
              onClick={() => {
                setStarting(true);
                void onStart(
                  picked.map((item) => item.id),
                  data.scannedAt,
                ).finally(() => {
                  setStarting(false);
                  setConfirming(false);
                });
              }}
            >
              Да, удалить
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={onClose}>
              Закрыть
            </Button>
            <Button variant="destructive" size="sm" disabled={picked.length === 0 || stale || tooMany} onClick={() => setConfirming(true)}>
              <Icon name="Trash2" className="size-4" />
              Удалить выбранное
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function DiskCard({ className }: { className?: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const { data, error, reload } = useLoad(() => rpc.call("disk_view", null));
  useRealtime("disk-changed", () => void reload());
  const [tab, setTab] = useStored("today.disk.tab", "Обзор");
  const [cleaning, setCleaning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const active = TABS.find((entry) => entry.title === tab) ?? TABS[0]!;
  const busy = data?.busy ?? null;
  const scan = data?.scan ?? null;

  const refresh = () => {
    setActionError(null);
    rpc.call("disk_refresh", null).then(
      () => void reload(),
      (cause: unknown) => setActionError(`Не удалось начать скан: ${message(cause)}`),
    );
  };
  const start = (ids: string[], scannedAt: number) =>
    rpc.call("disk_clean", { ids, scannedAt }).then(
      () => {
        setActionError(null);
        setCleaning(false);
        void reload();
      },
      (cause: unknown) => setActionError(`Очистка не началась: ${message(cause)}`),
    );

  return (
    <Section
      title="Диск"
      note={note(data)}
      className={className}
      actions={
        <>
          <Segmented title="Раздел диска" tabs={TABS.map((entry) => entry.title)} active={active.title} onChoose={setTab} />
          <Button variant="ghost" size="sm" disabled={busy !== null} onClick={refresh}>
            <Icon name="ArrowReloadHorizontal" className="size-4" />
            Обновить
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={cleaning}
            disabled={busy !== null || scan === null}
            onClick={() => {
              setActionError(null);
              setCleaning((open) => !open);
            }}
          >
            <Icon name="Trash2" className="size-4" />
            Почистить…
          </Button>
        </>
      }
    >
      {error === null ? null : <Problem>Не удалось прочитать данные диска: {error}</Problem>}
      {data?.error == null ? null : <Problem>Скан не удался: {data.error}</Problem>}
      {actionError === null ? null : <Problem>{actionError}</Problem>}
      {scan !== null && scan.warnings.length > 0 ? (
        <ul aria-label="Что скан не смог прочитать" className="flex flex-col gap-0.5 text-xs text-amber-600 dark:text-amber-400">
          {scan.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      {data === null && error === null ? <Placeholder>Загружаю…</Placeholder> : null}
      {data !== null && scan === null ? (
        <Placeholder>
          {busy !== null
            ? "Первый скан: считаю ворктри, Docker и кэши. Обычно 2–5 минут."
            : `Нажмите «Обновить». Скан займёт несколько минут и ничего не удаляет.${data.archiveFolder === "" ? "" : ` Перед ним транскрипты Claude Code копируются в ${data.archiveFolder}.`}`}
        </Placeholder>
      ) : null}
      {data?.lastClean ? <LastClean last={data.lastClean} /> : null}
      {scan !== null && cleaning && busy === null ? <Cleanup data={scan} onClose={() => setCleaning(false)} onStart={start} /> : null}
      {scan !== null && active.category === null ? (
        <div className="flex flex-col gap-5">
          <DiskBar data={scan} />
          <Areas data={scan} />
          <Growth history={data?.history ?? []} />
          {data?.archive ? (
            <p className="text-xs text-muted-foreground">
              Архив транскриптов {data.archiveFolder}: при последнем скане новых {data.archive.copied}, дописанных {data.archive.updated}
              {data.archive.versions > 0 ? `, версий рядом ${data.archive.versions}` : ""}
              {data.archive.failed > 0 ? `, не скопировано ${data.archive.failed} (подробности в логе плагина)` : ""}.
            </p>
          ) : null}
        </div>
      ) : null}
      {scan !== null && active.category !== null ? <CategoryList items={scan.items.filter((item) => item.category === active.category)} /> : null}
    </Section>
  );
}
