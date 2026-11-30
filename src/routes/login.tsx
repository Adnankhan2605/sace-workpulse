import { createFileRoute } from "@tanstack/react-router";
import { SignInView } from "@/components/sign-in-view";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "Sign in — Workpulse" },
      {
        name: "description",
        content:
          "Sign in to Workpulse to punch in, manage tasks, leave, leads and support tickets.",
      },
      { property: "og:title", content: "Sign in — Workpulse" },
      {
        property: "og:description",
        content: "Secure sign in for Workpulse employees and administrators.",
      },
    ],
  }),
  component: SignInView,
});
