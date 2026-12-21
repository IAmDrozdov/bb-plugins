// The sidebar footer's legend: what every dot and icon our plugins add to the sidebar means.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Cluster, ORDER, STATES } from "./dots";
import { WORKTREE_ICON, Glyph, PR, PULL, WORKTREE } from "./thread-badges";

const CSS = `
[data-start-presets-legend] { overflow: hidden; transition: height 350ms cubic-bezier(0.32, 0.72, 0, 1); font-size: 12px; line-height: 1.35; color: var(--muted-foreground); }
[data-start-presets-legend] > div { max-height: min(60vh, 560px); overflow-y: auto; padding: 8px; }
[data-start-presets-legend] h3 { margin: 12px 0 4px; font-size: 11px; font-weight: 600; color: var(--foreground); }
[data-start-presets-legend] section:first-child h3 { margin-top: 0; }
[data-start-presets-legend] dl { display: grid; grid-template-columns: 24px 1fr; gap: 5px 8px; margin: 0; }
[data-start-presets-legend] dt { display: flex; align-items: center; justify-content: center; height: 16px; }
[data-start-presets-legend] dt > svg, [data-start-presets-legend] dt [data-icon-root] { flex-shrink: 0; }
[data-start-presets-legend] dd { margin: 0; }
[data-start-presets-legend] p { margin: 6px 0 0; }
@media (prefers-reduced-motion: reduce) { [data-start-presets-legend] { transition: none; } }
`;

function Section({ title, rows, note }: { title: string; rows: readonly (readonly [icon: ReactNode, text: string])[]; note?: string }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        {rows.map(([icon, text]) => (
          <div key={text} style={{ display: "contents" }}>
            <dt aria-hidden>{icon}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {note === undefined ? null : <p>{note}</p>}
    </section>
  );
}

const branch = (state: keyof typeof WORKTREE) => <Glyph path={WORKTREE_ICON[state]} {...WORKTREE[state]} />;
const pull = (color: string) => <Glyph path={PULL} label="" color={color} />;
const small = { width: 13, height: 13 };

export function Legend() {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = inner.current;
    if (element === null) return;
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div data-start-presets-legend="" role="region" aria-label="Что значат значки" style={{ height }}>
      <style>{CSS}</style>
      <div ref={inner}>
        <Section
          title="Состояние чатов"
          rows={ORDER.map((state) => [<Cluster state={state} count={1} />, STATES[state].hint] as const)}
          note="Одна точка = один чат, свёрнутые дочерние тоже считаются. Нажмите на точки группы, чтобы выбрать чат."
        />
        <Section
          title="Ветка: отдельный ворктри"
          rows={[
            [branch("clean"), "Всё запушено"],
            [branch("changed"), "Есть локальные изменения"],
            [branch("unpushed"), "Есть неотправленные коммиты"],
          ]}
        />
        <Section
          title="Пул-реквесты"
          rows={[
            [pull(PR.open.color), "Открыт"],
            [pull(PR.draft.color), "Черновик или статус неизвестен"],
            [pull(PR.merged.color), "Влит"],
            [pull(PR.closed.color), "Закрыт без слияния"],
          ]}
        />
        <Section
          title="Строки под чатом и Recent"
          rows={[
            [<Icon name="Terminal" style={small} />, "Фоновая команда"],
            [<Icon name="Bot" style={small} />, "Фоновый агент"],
            [<Icon name="Archive" style={small} />, "Чат в архиве"],
          ]}
        />
      </div>
    </div>
  );
}
