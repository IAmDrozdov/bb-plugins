// Which bb project repairs the pull requests of which repository.
import { homedir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const entrySchema = z
  .object({
    /** The project's folder. */
    project: z.string().min(1),
    /** `owner/name` of the repositories it repairs. */
    repos: z.array(z.string().min(1)),
    /** A slash command the request starts with, when the project has a skill for it. */
    command: z.string().trim().default(""),
  })
  .strict();
const configSchema = z.array(entrySchema);

/** Empty: repositories are named in the setting. Read README, «The request», before adding one. */
export const DEFAULT_FIX_PROJECTS: z.input<typeof configSchema> = [];

export interface FixProject {
  projectId: string;
  name: string;
  hostId: string;
  command: string;
}

const expand = (path: string) => (path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);

/** The project for each configured repository whose folder is a bb project. Throws on a bad setting. */
export async function fixProjects(bb: BbPluginApi, setting: string): Promise<Map<string, FixProject>> {
  let config: z.infer<typeof configSchema>;
  try {
    config = configSchema.parse(JSON.parse(setting));
  } catch (error) {
    const detail = error instanceof z.ZodError ? z.prettifyError(error) : String(error);
    throw new Error(`Настройка «Проекты для починки PR» не читается: ${detail}`);
  }
  const projects = await bb.sdk.projects.list();
  const found = new Map<string, FixProject>();
  for (const entry of config) {
    const path = expand(entry.project);
    for (const project of projects) {
      const source = project.sources.find((candidate) => candidate.path === path);
      if (source === undefined) continue;
      const target = { projectId: project.id, name: project.name, hostId: source.hostId, command: entry.command };
      for (const repo of entry.repos) found.set(repo, target);
      break;
    }
  }
  return found;
}
