// bb-plugin-reply-forms frontend: a `questions` code fence drawn as a form, a `::report` directive, and no list of messages over it.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { QuestionsFence } from "@/components/questions-fence";
import { ReportDirective } from "@/components/report-directive";

export default definePluginApp((app) => {
  app.slots.experimental_codeFenceRenderer({
    id: "questions",
    languages: ["questions"],
    component: QuestionsFence,
  });
  app.slots.messageDirective({
    id: "report",
    component: ReportDirective,
  });
  // bb's list of messages lies over the right edge of a wide document and takes its clicks. This empty one stands in for it.
  app.slots.experimental_threadRailOutline({ id: "none", component: () => null });
});
