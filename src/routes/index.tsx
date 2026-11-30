import * as React from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { useApp } from "@/lib/store";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Workpulse — Workforce Operations Hub" },
      {
        name: "description",
        content: "Workpulse unified workforce operations and management portal.",
      },
    ],
  }),
  component: RootRedirect,
});

function RootRedirect() {
  const { me, ready } = useApp();
  const navigate = useNavigate();

  React.useEffect(() => {
    if (!ready) return;
    if (me) {
      void navigate({ to: "/dashboard", replace: true });
    } else {
      void navigate({ to: "/login", replace: true });
    }
  }, [ready, me, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin text-[#5B00A3]" />
        <span>Loading Workpulse…</span>
      </div>
    </div>
  );
}
