// bb-plugin-reply-forms frontend: a `questions` code fence drawn as a form, a `::report` directive with no list of messages over it,
// videos of framed pages on a TV, and links on file names.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { FileLinks } from "@/components/file-links";
import { PreviewVideos } from "@/components/preview-videos";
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
  app.slots.experimental_appOverlay({ id: "preview-videos", component: PreviewVideos });
  app.slots.experimental_threadHeaderRow({ id: "file-links", component: FileLinks });
  // bb's list of messages lies over the right edge of a wide document and takes its clicks. This empty one stands in for it.
  app.slots.experimental_threadRailOutline({ id: "none", component: () => null });
});
