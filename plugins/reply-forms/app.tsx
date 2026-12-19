// bb-plugin-reply-forms frontend: a `questions` code fence drawn as a form, and a `::report` directive.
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
});
