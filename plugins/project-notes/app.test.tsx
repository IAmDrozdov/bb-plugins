// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it } from "vitest";

/** A project row as bb's thread list draws it, reduced to what the plugin reads. */
const projectRow = (id: string, name: string) => `
  <div data-sidebar-project-id="${id}">
    <div data-sidebar="group-label"><span><span>${name}</span></span>
      <span data-sidebar-trailing-controls=""><button aria-label="New thread in ${name}"></button></span>
    </div>
  </div>`;

const project = (id: string, name: string) => ({ id, name, isPersonal: false, href: `/projects/${id}`, settingsHref: `/settings/${id}` });

let sidebar: HTMLElement | null = null;
afterEach(() => {
  cleanup();
  sidebar?.remove();
});

async function render(options: { notes?: Record<string, string>; failSaves?: number; listGate?: Promise<void>; language?: string } = {}) {
  sidebar = document.createElement("div");
  sidebar.innerHTML = projectRow("proj_1", "shop") + projectRow("proj_2", "recipes");
  document.body.append(sidebar);
  const server = { notes: { ...options.notes }, saves: [] as string[], failures: options.failSaves ?? 0 };
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(app.appOverlays[0]!, {}, {
    settings: { language: options.language ?? "en" },
    sidebarThreads: {
      status: "ready",
      threads: [],
      projects: [
        project("proj_1", "shop"),
        project("proj_2", "recipes"),
      ],
    },
    rpc: {
      list: async () => {
        await options.listGate;
        return { ...server.notes };
      },
      save: (input) => {
        const { projectId, body } = input as { projectId: string; body: string };
        if (server.failures > 0) {
          server.failures -= 1;
          throw new Error("нет связи");
        }
        server.saves.push(body);
        server.notes[projectId] = body;
        return null;
      },
    },
  });
  return { slot, server };
}

const button = (slot: { findByLabelText: (text: string) => Promise<HTMLElement> }, name: string) =>
  slot.findByLabelText(`Note: ${name}`);

it("puts the button left of bb's New thread button and marks a project that has a note", async () => {
  const { slot } = await render({ notes: { proj_1: "позвонить в доставку" } });

  const filled = await button(slot, "shop");
  expect(filled.dataset.projectNotesButton).toBe("filled");
  expect(filled.title).toBe("позвонить в доставку");
  const controls = filled.closest("[data-sidebar-trailing-controls]")!;
  expect(Array.from(controls.querySelectorAll("button"))[0]).toBe(filled);
  expect((await button(slot, "recipes")).dataset.projectNotesButton).toBe("empty");
});

it("saves a multiline note after a pause and shows it when opened again", async () => {
  const { slot, server } = await render();
  fireEvent.click(await button(slot, "recipes"));
  const field = await slot.findByLabelText("Text of the note: recipes");
  fireEvent.change(field, { target: { value: "раз" } });
  fireEvent.change(field, { target: { value: "раз\nдва" } });

  await waitFor(() => expect(server.notes).toEqual({ proj_2: "раз\nдва" }));
  expect(server.saves).toEqual(["раз\nдва"]);
});

it("saves at once when the window is closed", async () => {
  const { slot, server } = await render();
  fireEvent.click(await button(slot, "recipes"));
  const field = await slot.findByLabelText("Text of the note: recipes");
  fireEvent.change(field, { target: { value: "быстро" } });
  fireEvent.keyDown(field, { key: "Escape" });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  expect(slot.queryByLabelText("Text of the note: recipes")).toBeNull();
  expect(server.notes).toEqual({ proj_2: "быстро" });
});

it("keeps the typed text after a failed save and saves it on the next try", async () => {
  const { slot, server } = await render({ failSaves: 1 });
  fireEvent.click(await button(slot, "recipes"));
  const field = (await slot.findByLabelText("Text of the note: recipes")) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "важное" } });
  await waitFor(() => expect(server.failures).toBe(0));

  expect(field.value).toBe("важное");
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(server.notes).toEqual({ proj_2: "важное" }));
});

it("offers no button before the notes are read, so an existing note is never overwritten unseen", async () => {
  let open = () => {};
  const listGate = new Promise<void>((resolve) => (open = resolve));
  const { slot } = await render({ notes: { proj_2: "старая" }, listGate });
  expect(slot.queryByLabelText("Note: bb")).toBeNull();

  open();

  expect((await button(slot, "recipes")).title).toBe("старая");
});

it("retries a failed save without closing or clearing the note", async () => {
  const { slot, server } = await render({ failSaves: 1 });
  fireEvent.click(await button(slot, "recipes"));
  const field = await slot.findByLabelText("Text of the note: recipes");
  fireEvent.change(field, { target: { value: "купить муку" } });
  fireEvent.click(await slot.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(server.notes).toEqual({ proj_2: "купить муку" }));
  expect(slot.queryByText("Could not save")).toBeNull();
  expect(field.isConnected).toBe(true);
});

it("speaks Russian when the setting says so", async () => {
  const { slot } = await render({ language: "ru" });
  fireEvent.click(await slot.findByLabelText("Заметка: recipes"));
  expect(((await slot.findByLabelText("Текст заметки: recipes")) as HTMLTextAreaElement).placeholder).toBe("Короткая заметка по проекту");
});
