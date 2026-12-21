// The todo list of one day, with arrows to the days before.
import { useState, useEffect, useRef } from "react";
import type { FormEvent } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { dayDate, shiftDay } from "./day";
import { message, useLoad } from "./live";
import { Placeholder, Problem, Section } from "./section";
import type { rpcContract, Todo } from "./server";

const shortDay = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
const weekDay = new Intl.DateTimeFormat("ru-RU", { weekday: "short", day: "numeric", month: "short" });

/** "12 дек." for a YYYY-MM-DD day. */
const dayLabel = (day: string) => shortDay.format(dayDate(day));

/** What the arrows stand around: "Сегодня", "Вчера, 13 дек." or "пт, 11 дек.". */
function stepLabel(day: string, today: string): string {
  if (day === today) return "Сегодня";
  if (day === shiftDay(today, -1)) return `Вчера, ${dayLabel(day)}`;
  return weekDay.format(dayDate(day));
}

function TodoRow({
  todo,
  day,
  onToggle,
  onRemove,
}: {
  todo: Todo;
  /** The day being shown: a todo is ticked here only when it was finished on it. */
  day: string;
  onToggle: (done: boolean) => void;
  onRemove: () => void;
}) {
  const finished = todo.doneDay === day;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);
  const schedule = () => {
    if (timer.current !== null) return;
    setPending(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setPending(false);
      onRemove();
    }, 6000);
  };
  if (pending) return (
    <li className="flex items-center justify-between gap-2 py-2 text-sm" role="status">
      <span className="truncate text-muted-foreground">Удаляем «{todo.title}»…</span>
      <Button variant="ghost" size="sm" onClick={() => {
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = null;
        setPending(false);
      }}>Отменить</Button>
    </li>
  );
  return (
    <li className="today-task group flex items-start gap-3 py-3 text-sm leading-6">
      <Checkbox
        className="mt-1 rounded-full"
        checked={finished}
        onCheckedChange={(checked) => onToggle(checked === true)}
        aria-label={finished ? `Вернуть в работу: ${todo.title}` : `Отметить сделанной: ${todo.title}`}
      />
      <span className={cn("min-w-0 flex-1 break-words", finished && "text-muted-foreground line-through")}>
        {todo.title}
      </span>
      {finished ? null : todo.doneDay !== null ? (
        <span className="shrink-0 text-xs leading-6 text-muted-foreground" title="В этот день была ещё открыта">
          сделана {dayLabel(todo.doneDay)}
        </span>
      ) : todo.day !== day ? (
        <span className="shrink-0 text-xs leading-6 text-muted-foreground" title="Перенесена с прошлого дня">
          с {dayLabel(todo.day)}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="today-more -my-0.5 size-7 shrink-0 text-muted-foreground" aria-label={`Действия: ${todo.title}`}>
            <span aria-hidden className="text-xs tracking-wider">•••</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" mobileTitle={todo.title}>
          <DropdownMenuItem className="text-destructive" onSelect={schedule}>
            <Icon name="Trash2" className="size-4" />Удалить
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

export function TodosCard({ className }: { className?: string }) {
  const rpc = useRpc<typeof rpcContract>();
  // The day asked for; null follows today, also across midnight.
  const [target, setTarget] = useState<string | null>(null);
  const { data, error, reload, setData, setError } = useLoad(() => rpc.call("todos_list", { day: target }), target);
  useRealtime("todos-changed", () => void reload());
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);

  // Everything on screen is the day the list came for; writes go to that same day.
  const past = data !== null && data.day !== data.today;
  const writeDay = data === null || !past ? null : data.day;

  const step = (delta: number) => {
    if (data === null) return;
    const next = shiftDay(target ?? data.today, delta);
    setTarget(next >= data.today ? null : next);
  };

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = title.trim();
    if (next === "" || adding) return;
    setAdding(true);
    try {
      await rpc.call("todos_add", { title: next, day: writeDay });
      setTitle("");
      await reload();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setAdding(false);
    }
  };

  const toggle = (todo: Todo, done: boolean) => {
    // The tick shows at once; the server's list replaces it when the write lands.
    setData(
      (current) =>
        current && {
          ...current,
          todos: current.todos.map((item) =>
            item.id === todo.id ? { ...item, done, doneDay: done ? current.day : null } : item,
          ),
        },
    );
    rpc.call("todos_set_done", { id: todo.id, done, day: writeDay }).then(reload, (cause: unknown) => {
      setError(message(cause));
      void reload();
    });
  };
  const remove = (todo: Todo) => {
    rpc.call("todos_remove", { id: todo.id }).then(reload, (cause: unknown) => setError(message(cause)));
  };

  const todos = data?.todos ?? [];
  const finished = todos.filter((todo) => todo.doneDay === data?.day);
  const open = todos.filter((todo) => todo.doneDay !== data?.day);
  const count = todos.length > 0 ? `${finished.length} из ${todos.length} сделано` : null;

  return (
    <Section
      title="Задачи на день"
      note={count ?? (past ? "Что было сделано" : "Что важно успеть сегодня")}
      className={className}
      actions={
        <>
          {past ? (
            // The arrows reach today as well; on a narrow card the label needs the room.
            <Button variant="outline" size="sm" className="today-return mr-1 hidden sm:inline-flex" onClick={() => setTarget(null)}>
              Сегодня
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Предыдущий день"
            disabled={data === null}
            onClick={() => step(-1)}
          >
            <Icon name="ChevronLeft" className="size-4" />
          </Button>
          <span className="min-w-16 whitespace-nowrap text-center text-sm font-medium" data-testid="todos-day">
            {data === null ? "" : stepLabel(data.day, data.today)}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Следующий день"
            disabled={!past}
            onClick={() => step(1)}
          >
            <Icon name="ChevronRight" className="size-4" />
          </Button>
        </>
      }
    >
      <form onSubmit={add} className="today-add flex items-center gap-2 rounded-lg text-file-accent">
        <label className="flex min-w-0 flex-1 cursor-text items-center gap-2">
          <Icon name="Plus" aria-hidden className="size-4 shrink-0" />
          <Input
            className="h-10 min-w-0 text-foreground" disabled={adding}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={past ? `Добавить за ${dayLabel(data.day)}` : "Новая задача"}
            aria-label="Новая задача"
            maxLength={200}
          />
        </label>
        <Button type="submit" variant="ghost" className="h-10" disabled={adding || title.trim() === ""}>
          Добавить
        </Button>
      </form>
      {error === null ? null : <Problem>{error}</Problem>}
      {data === null ? (
        error === null ? (
          <Placeholder>Загружаю…</Placeholder>
        ) : null
      ) : todos.length === 0 ? (
        <Placeholder>{past ? "В этот день записей нет." : "Пока пусто. Добавьте первую задачу."}</Placeholder>
      ) : (
        <ul className="divide-y divide-border">
          {[...open, ...finished].map((todo) => (
            <TodoRow
              key={data.day + todo.id}
              todo={todo}
              day={data.day}
              onToggle={(next) => toggle(todo, next)}
              onRemove={() => remove(todo)}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}
