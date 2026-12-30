// Project Notes frontend: a note button on every project row and the window it opens.
import { memo, useRef, useState } from "react";
import { definePluginApp, experimental_useSidebarThreads as useSidebarThreads, useSettings } from "@get-bb/plugin-sdk/app";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { AtStart, useProjectRows } from "./project-rows";
import { NOTE_MAX_LENGTH } from "./shared";
import { stringsFor, type Strings } from "./strings";
import { useNotes, type NotesState } from "./use-notes";

// The button shows with bb's own row buttons: on hover, focus or an open menu; on a touch screen
// an empty note shows only on an unfolded project.
const CSS = `
[data-project-notes-button] { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 6px; color: var(--muted-foreground); cursor: pointer; }
[data-project-notes-button]:hover, [data-project-notes-button][data-state="open"] { color: var(--foreground); background: var(--state-hover); }
[data-project-notes-button]:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
@media (pointer: coarse) {
  [data-project-notes-button] { width: 36px; height: 36px; }
  [data-project-notes-button] svg { width: 19px; height: 19px; }
}
@media (hover: none) {
  [data-sidebar="group-label"]:has(> span:first-child > button[aria-expanded="false"]) [data-project-notes-button="empty"]:not([data-state="open"]) { visibility: hidden; pointer-events: none; }
}
@media (hover: hover) {
  [data-sidebar="group-label"]:not(:hover, :has(:focus-visible), :has([data-sidebar-hover-actions-open="true"])) [data-project-notes-button]:not([data-state="open"]) { opacity: 0; pointer-events: none; }
}
`;

function NoteIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z" fill={filled ? "currentColor" : "none"} fillOpacity={0.25} />
      <path d="M15 3v4a2 2 0 0 0 2 2h4" />
      {filled ? <path d="M7.5 13h9M7.5 17h5" /> : null}
    </svg>
  );
}

const NoteButton = memo(function NoteButton({
  projectId,
  name,
  body,
  status,
  t,
  onEdit,
  onClose,
}: {
  t: Strings;
  name: string;
  body: string;
  status: NotesState["status"][string];
  projectId: string;
  onEdit: (projectId: string, body: string) => void;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const filled = body.trim() !== "";
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) onClose();
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-project-notes-button={filled ? "filled" : "empty"}
          aria-label={t.noteOf(name)}
          title={open ? undefined : filled ? body : t.note}
        >
          <NoteIcon filled={filled} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="w-80 max-h-[85dvh] overflow-y-auto p-3"
        mobileTitle={t.noteOf(name)}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const end = field.current?.value.length ?? 0;
          field.current?.focus();
          field.current?.setSelectionRange(end, end);
        }}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-sm font-medium" title={name}>{name}</p>
          <button type="button" className="min-h-11 px-2 text-sm font-medium text-file-accent md:hidden pointer-coarse:md:block" onClick={() => change(false)}>
            {t.done}
          </button>
        </div>
        <Textarea
          ref={field}
          className="field-sizing-content max-h-[60dvh] pointer-coarse:text-[16px] min-h-28 resize-none rounded-none border-0 p-0 text-sm leading-5 focus-visible:ring-0"
          value={body}
          onChange={(event) => onEdit(projectId, event.target.value)}
          placeholder={t.placeholder}
          aria-label={t.textOf(name)}
          maxLength={NOTE_MAX_LENGTH}
        />
        <div role="status" className="flex items-center justify-between gap-2 text-xs text-muted-foreground empty:hidden">
          {status === "saving" && t.saving}
          {status === "failed" && <>
            <span className="text-destructive">{t.failed}</span>
            <button type="button" className="min-h-8 px-1 text-file-accent pointer-coarse:min-h-11" onClick={onClose}>{t.retry}</button>
          </>}
        </div>
      </PopoverContent>
    </Popover>
  );
});

function ProjectNotes() {
  const { projects } = useSidebarThreads();
  const t = stringsFor(useSettings().values?.language);
  const rows = useProjectRows();
  const { notes, edit, flush, status } = useNotes(t);
  if (notes === null) return null;
  return (
    <>
      <style>{CSS}</style>
      {projects.map((project) => {
        const row = rows.get(project.id);
        return row === undefined ? null : (
          <AtStart key={project.id} parent={row}>
            <NoteButton
              name={project.name}
              body={notes[project.id] ?? ""}
              projectId={project.id}
              status={status[project.id]}
              t={t}
              onEdit={edit}
              onClose={flush}
            />
          </AtStart>
        );
      })}
    </>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "project-notes", component: ProjectNotes });
});
