// The `questions` block: its schema, the saved form state, and the reply text. Pure, no React.
import { z } from "zod";

export const OTHER = "__other";

const optionSchema = z.object({
  id: z.string().trim().min(1).max(24),
  label: z.string().trim().min(1).max(600),
  detail: z.string().trim().max(1200).optional(),
  recommended: z.boolean().optional(),
});

const questionSchema = z.object({
  id: z.string().trim().min(1).max(24),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(4000).optional(),
  options: z.array(optionSchema).max(8).default([]),
  multi: z.boolean().default(false),
  allowOther: z.boolean().default(true),
  optional: z.boolean().optional(),
});

const questionSetSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    intro: z.string().trim().max(4000).optional(),
    locale: z.enum(["ru", "en"]).optional(),
    questions: z.array(questionSchema).min(1).max(12),
  })
  .superRefine((set, ctx) => {
    const seen = new Set<string>();
    for (const question of set.questions) {
      if (seen.has(question.id)) {
        ctx.addIssue({ code: "custom", message: `duplicate question id "${question.id}"` });
      }
      seen.add(question.id);
      const optionIds = new Set<string>();
      for (const option of question.options) {
        if (option.id === OTHER || optionIds.has(option.id)) {
          ctx.addIssue({
            code: "custom",
            message: `bad or duplicate option id "${option.id}" in question "${question.id}"`,
          });
        }
        optionIds.add(option.id);
      }
      if (question.options.length === 0 && !question.allowOther) {
        ctx.addIssue({
          code: "custom",
          message: `question "${question.id}" has no options and no free text`,
        });
      }
    }
  });

export type QuestionSet = z.infer<typeof questionSetSchema>;
export type Question = QuestionSet["questions"][number];

const answerSchema = z.object({
  choices: z.array(z.string().max(24)).max(8).default([]),
  otherSelected: z.boolean().default(false),
  other: z.string().max(4000).default(""),
  note: z.string().max(4000).default(""),
});

const formStateSchema = z.object({
  answers: z.record(z.string(), answerSchema).default({}),
  general: z.string().max(4000).default(""),
  submittedAt: z.string().nullable().default(null),
});

export type Answer = z.infer<typeof answerSchema>;
export type FormState = z.infer<typeof formStateSchema>;

export type ParseResult =
  | { ok: true; set: QuestionSet }
  | { ok: false; error: string };

/** Parse the body of a `questions` fence. */
export function parseQuestionSet(code: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(code);
  } catch (cause) {
    return { ok: false, error: `not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  const parsed = questionSetSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
    return { ok: false, error: `${issue?.message ?? "invalid block"}${where}` };
  }
  return { ok: true, set: parsed.data };
}

function initialAnswer(question: Question): Answer {
  const recommended = question.options.filter((option) => option.recommended === true).map((option) => option.id);
  return {
    choices: question.multi ? recommended : recommended.slice(0, 1),
    otherSelected: question.options.length === 0,
    other: "",
    note: "",
  };
}

/** The state of a form nobody has touched: recommended options are selected. */
export function initialState(set: QuestionSet): FormState {
  const answers: Record<string, Answer> = {};
  for (const question of set.questions) answers[question.id] = initialAnswer(question);
  return { answers, general: "", submittedAt: null };
}

/** Read a saved state and fit it to the block: unknown questions and options are dropped. */
export function restoreState(set: QuestionSet, saved: string | null): FormState {
  const fresh = initialState(set);
  if (saved === null) return fresh;
  let raw: unknown;
  try {
    raw = JSON.parse(saved);
  } catch {
    return fresh;
  }
  const parsed = formStateSchema.safeParse(raw);
  if (!parsed.success) return fresh;
  for (const question of set.questions) {
    const answer = parsed.data.answers[question.id];
    if (answer === undefined) continue;
    const known = new Set(question.options.map((option) => option.id));
    const choices = answer.choices.filter((id) => known.has(id));
    fresh.answers[question.id] = {
      choices: question.multi ? choices : choices.slice(0, 1),
      otherSelected: question.options.length === 0 || (question.allowOther && answer.otherSelected),
      other: answer.other,
      note: answer.note,
    };
  }
  return { answers: fresh.answers, general: parsed.data.general, submittedAt: parsed.data.submittedAt };
}

function isAnswered(answer: Answer | undefined): boolean {
  if (answer === undefined) return false;
  if (answer.otherSelected) return answer.other.trim() !== "";
  return answer.choices.length > 0;
}

/** A free-text question may stay empty unless the block says otherwise. */
export function isOptional(question: Question): boolean {
  return question.optional ?? question.options.length === 0;
}

/** Ids of the questions that still need an answer. */
export function unanswered(set: QuestionSet, state: FormState): string[] {
  return set.questions
    .filter((question) => !isOptional(question) && !isAnswered(state.answers[question.id]))
    .map((question) => question.id);
}

export interface ReplyStrings {
  heading: string;
  other: string;
  note: string;
  general: string;
  skipped: string;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Keep the same question and option order as the outgoing message. */
export function selectionSummary(set: QuestionSet, state: FormState, other: string): string {
  return set.questions.flatMap(question => {
    const answer = state.answers[question.id];
    if (!answer) return [];
    const selected = question.options.filter(o => answer.choices.includes(o.id))
      .map(o => o.id + ". " + oneLine(o.label));
    if (answer.otherSelected && answer.other.trim()) selected.push(other);
    return selected.length ? [question.id + " · " + selected.join(", ")] : [];
  }).join("　");
}

/** The chat message that carries the answers back to the agent. */
export function formatReply(set: QuestionSet, state: FormState, strings: ReplyStrings): string {
  const lines = [`${strings.heading}: ${oneLine(set.title)}`, ""];
  for (const question of set.questions) {
    const answer = state.answers[question.id] ?? initialAnswer(question);
    const parts = question.options
      .filter((option) => answer.choices.includes(option.id))
      .map((option) => `${option.id}. ${oneLine(option.label)}`);
    if (answer.otherSelected && answer.other.trim() !== "") {
      parts.push(question.options.length === 0 ? oneLine(answer.other) : `${strings.other}: ${oneLine(answer.other)}`);
    }
    lines.push(`${question.id}. ${oneLine(question.title)}: ${parts.length === 0 ? strings.skipped : parts.join("; ")}`);
    if (answer.note.trim() !== "") lines.push(`  ${strings.note}: ${oneLine(answer.note)}`);
  }
  if (state.general.trim() !== "") lines.push("", `${strings.general}: ${oneLine(state.general)}`);
  return lines.join("\n");
}
