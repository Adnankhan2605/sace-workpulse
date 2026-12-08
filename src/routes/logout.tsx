import * as React from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Loader2, LogOut } from "lucide-react";
import { useApp } from "@/lib/store";

export const Route = createFileRoute("/logout")({
  head: () => ({
    meta: [
      { title: "Signing out — Workpulse" },
      {
        name: "description",
        content: "Signing out of your Workpulse portal session.",
      },
    ],
  }),
  component: LogoutPage,
});

function LogoutPage() {
  const { logout, ready, me, pendingPreviousEod, activePunchIn, openPreviousEodModal } = useApp();
  const navigate = useNavigate();
  const startedRef = React.useRef(false);

  React.useEffect(() => {
    if (!ready) return;
    if (startedRef.current) return;
    startedRef.current = true;
    let active = true;
    (async () => {
      if (me && me.role !== "super_admin") {
        if (pendingPreviousEod.required && pendingPreviousEod.missingDate) {
          openPreviousEodModal("logout");
          if (active) {
            void navigate({ to: "/dashboard", replace: true });
          }
          return;
        }
        if (activePunchIn?.punchIn) {
          if (active) {
            void navigate({ to: "/attendance", replace: true });
          }
          return;
        }
      }
      try {
        await logout();
      } finally {
        if (active) {
          void navigate({ to: "/login", replace: true });
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [logout, navigate, ready, me, pendingPreviousEod, activePunchIn, openPreviousEodModal]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background px-6 text-center">
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-8 shadow-sm max-w-sm w-full">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-purple-100 text-[#5B00A3]">
          <LogOut className="h-5 w-5" />
        </div>
        <h1 className="text-lg font-semibold text-foreground">Signing out…</h1>
        <p className="text-xs text-muted-foreground">
          Safely closing your Workpulse session and redirecting to sign in.
        </p>
        <Loader2 className="mt-1 h-4 w-4 animate-spin text-[#5B00A3]" />
      </div>
    </div>
  );
}
