import { createFileRoute } from "@tanstack/react-router";
import { MeetingsWorkspacePage } from "./mom";

export const Route = createFileRoute("/meetings")({
  head: () => ({
    meta: [{ title: "Meetings · SACE Workpulse" }],
  }),
  component: MeetingsWorkspacePage,
});
