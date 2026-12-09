import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { LifeBuoy, Plus } from "lucide-react";
import { AppShell, EmptyState, PageHeader } from "@/components/app-shell";
import { StatusPill } from "@/components/portal-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useApp, newId, isoNow } from "@/lib/store";
import { fmtDateTime, titleCase } from "@/lib/format";
import type { Priority, TicketCategory, TicketStatus } from "@/lib/types";

export const Route = createFileRoute("/tickets")({
  head: () => ({
    meta: [
      { title: "Support Tickets — SACE Portal" },
      {
        name: "description",
        content: "Raise and track internal support tickets across HR, IT, payroll and platform.",
      },
      { property: "og:title", content: "Support Tickets — SACE Portal" },
      { property: "og:description", content: "Internal helpdesk for the SACE workforce portal." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: () => (
    <AppShell>
      <TicketsPage />
    </AppShell>
  ),
});

const CATEGORIES: TicketCategory[] = ["platform", "hr", "work", "it", "payroll", "other"];
const STATUSES: TicketStatus[] = [
  "created",
  "open",
  "in_progress",
  "waiting_employee",
  "completed",
  "closed",
];

function TicketsPage() {
  const { state, me, can, canEditModule, update, refreshSupportTickets, saveTicket, log, notify } =
    useApp();
  const isAgent = can("view_all_tickets");
  const canEditTickets = canEditModule("messages_tickets");
  const [filter, setFilter] = React.useState<"all" | TicketStatus>("all");

  React.useEffect(() => {
    void refreshSupportTickets();
    const onPortalUpdated = () => {
      void refreshSupportTickets();
    };
    window.addEventListener("workpulse:portal-updated", onPortalUpdated);
    return () => window.removeEventListener("workpulse:portal-updated", onPortalUpdated);
  }, [refreshSupportTickets]);

  if (!me) return null;

  const tickets = state.tickets
    .filter((t) => (isAgent ? true : t.createdById === me.id || t.ownerId === me.id))
    .filter((t) => (filter === "all" ? true : t.status === filter))
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));

  return (
    <>
      <PageHeader
        title="Support Tickets"
        description={
          isAgent ? "Every ticket raised by the team." : "Your requests and their progress."
        }
        actions={
          canEditTickets ? (
            <div className="flex items-center gap-2">
              {tickets.some((t) => t.status === "created" || t.status === "open") && (
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full text-xs"
                  onClick={async () => {
                    const createdTickets = state.tickets.filter((t) => t.status === "created");
                    for (const t of createdTickets) {
                      await saveTicket({ ...t, status: "open" });
                    }
                    update((d) => {
                      d.notifications.forEach((n) => {
                        if (n.userId === me?.id && n.href?.startsWith("/tickets")) {
                          n.read = true;
                        }
                      });
                    });
                    toast.success("All tickets acknowledged");
                  }}
                >
                  Acknowledge all
                </Button>
              )}
              <NewTicket />
            </div>
          ) : undefined
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        {(["all", ...STATUSES] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={filter === s ? "default" : "outline"}
            className="rounded-full"
            onClick={() => setFilter(s as "all" | TicketStatus)}
          >
            {s === "all" ? "All" : titleCase(s)}
          </Button>
        ))}
      </div>

      {tickets.length === 0 ? (
        <EmptyState title="No tickets here" hint="Raise a ticket and our team will pick it up." />
      ) : (
        <div className="space-y-3">
          {tickets.map((t) => {
            const owner = state.users.find((u) => u.id === t.ownerId);
            const author = state.users.find((u) => u.id === t.createdById);
            return (
              <Card key={t.id} className="rounded-2xl">
                <CardContent className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-semibold">
                        <LifeBuoy className="h-4 w-4 text-primary" />
                        {t.code} · {t.subject}
                      </p>
                      <p className="mt-1 text-sm text-muted-foreground">{t.description}</p>
                      <p className="mt-2 text-xs text-muted-foreground">
                        {titleCase(t.category)} · raised by {author?.fullName} on{" "}
                        {fmtDateTime(t.createdAt)} ·{" "}
                        {owner ? `owned by ${owner.fullName}` : "unassigned"}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusPill value={t.status} />
                      <StatusPill value={t.priority} />
                    </div>
                  </div>

                  {t.comments.filter((c) => isAgent || !c.internal).length > 0 && (
                    <div className="mt-4 space-y-2 border-t border-border pt-3">
                      {t.comments
                        .filter((c) => isAgent || !c.internal)
                        .map((c) => (
                          <p key={c.id} className="text-sm">
                            <span className="font-medium">
                              {state.users.find((u) => u.id === c.authorId)?.fullName}
                            </span>{" "}
                            <span className="text-xs text-muted-foreground">
                              {fmtDateTime(c.at)}
                            </span>
                            {c.internal ? (
                              <span className="ml-1 text-xs text-warning">(internal)</span>
                            ) : null}
                            <br />
                            <span className="text-muted-foreground">{c.body}</span>
                          </p>
                        ))}
                    </div>
                  )}

                  {canEditTickets && <ReplyBox ticketId={t.id} isAgent={isAgent} />}

                  {isAgent && canEditTickets && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Select
                        value={t.status}
                        onValueChange={async (v) => {
                          const res = await saveTicket({
                            ...t,
                            status: v as TicketStatus,
                            ownerId: t.ownerId ?? me!.id,
                          });
                          if (!res.ok) {
                            toast.error(res.error || "Failed to update ticket status.");
                            return;
                          }
                          log("ticket_status", `${t.code} → ${v}`);
                          notify(
                            t.createdById,
                            `Ticket ${t.code} updated`,
                            `Status is now ${titleCase(v)}.`,
                            "/tickets",
                          );
                        }}
                      >
                        <SelectTrigger className="w-52">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {STATUSES.map((s) => (
                            <SelectItem key={s} value={s}>
                              {titleCase(s)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {!t.ownerId && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            const res = await saveTicket({ ...t, ownerId: me!.id });
                            if (!res.ok) {
                              toast.error(res.error || "Failed to assign ticket.");
                            }
                          }}
                        >
                          Assign to me
                        </Button>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

function ReplyBox({ ticketId, isAgent }: { ticketId: string; isAgent: boolean }) {
  const { state, me, saveTicket } = useApp();
  const [body, setBody] = React.useState("");
  const [internal, setInternal] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  return (
    <form
      className="mt-3 flex flex-wrap gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!body.trim() || !me || sending) return;
        const ticket = state.tickets.find((x) => x.id === ticketId);
        if (!ticket) return;
        setSending(true);
        try {
          const res = await saveTicket({
            ...ticket,
            comments: [
              ...ticket.comments,
              {
                id: newId(),
                authorId: me.id,
                body: body.trim(),
                at: isoNow(),
                internal,
              },
            ],
          });
          if (!res.ok) {
            toast.error(res.error || "Failed to save reply.");
            return;
          }
          setBody("");
          toast.success("Reply added");
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Failed to save reply.");
        } finally {
          setSending(false);
        }
      }}
    >
      <Input
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Add a reply…"
        className="min-w-[200px] flex-1"
        aria-label="Reply"
      />
      {isAgent && (
        <Button
          type="button"
          variant={internal ? "default" : "outline"}
          size="sm"
          onClick={() => setInternal(!internal)}
        >
          Internal
        </Button>
      )}
      <Button type="submit" size="sm" disabled={sending}>
        {sending ? "Sending…" : "Reply"}
      </Button>
    </form>
  );
}

function NewTicket() {
  const { state, me, saveTicket, log } = useApp();
  const [open, setOpen] = React.useState(false);
  const [subject, setSubject] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [category, setCategory] = React.useState<TicketCategory>("platform");
  const [priority, setPriority] = React.useState<Priority>("medium");
  const [submitting, setSubmitting] = React.useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="mr-1 h-4 w-4" /> Raise ticket
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Raise a support ticket</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!subject.trim() || !me || submitting) return;
            setSubmitting(true);
            try {
              const nextSeq =
                Math.max(
                  state.ticketSeq || 1000,
                  ...state.tickets.map(
                    (t) => Number(String(t.code).replace(/[^0-9]/g, "")) || 1000,
                  ),
                ) + 1;
              const res = await saveTicket({
                id: newId(),
                code: `TKT-${String(nextSeq).padStart(4, "0")}`,
                subject: subject.trim(),
                category,
                description: description.trim(),
                priority,
                status: "created",
                createdById: me.id,
                ownerId: null,
                createdAt: isoNow(),
                comments: [],
              });
              if (!res.ok) {
                toast.error(res.error || "Failed to save support ticket to database.");
                return;
              }
              log("ticket_created", subject.trim());
              toast.success("Ticket raised");
              setSubject("");
              setDescription("");
              setOpen(false);
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Failed to raise support ticket.");
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="subject">Subject</Label>
            <Input
              id="subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="desc">Description</Label>
            <Textarea
              id="desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Category</Label>
              <Select value={category} onValueChange={(v) => setCategory(v as TicketCategory)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {titleCase(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Priority</Label>
              <Select value={priority} onValueChange={(v) => setPriority(v as Priority)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["low", "medium", "high", "urgent"] as Priority[]).map((p) => (
                    <SelectItem key={p} value={p}>
                      {titleCase(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Submitting…" : "Submit ticket"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
