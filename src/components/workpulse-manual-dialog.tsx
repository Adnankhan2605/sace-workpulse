import * as React from "react";
import { toast } from "sonner";
import {
  BookOpen,
  Calculator,
  CheckCircle2,
  Download,
  FileText,
  Info,
  Loader2,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  WORKPULSE_MANUAL_CHAPTERS,
  buildWorkpulseManualBytes,
  downloadWorkpulseManualPdf,
} from "@/lib/workpulse-manual";
import { cn } from "@/lib/utils";

interface WorkpulseManualDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function WorkpulseManualDialog({ open, onOpenChange }: WorkpulseManualDialogProps) {
  const [viewMode, setViewMode] = React.useState<"reader" | "pdf">("reader");
  const [selectedChapter, setSelectedChapter] = React.useState(0);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [downloading, setDownloading] = React.useState(false);
  const [pdfBlobUrl, setPdfBlobUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open || viewMode !== "pdf") {
      return;
    }
    const bytes = new Uint8Array(buildWorkpulseManualBytes());
    const blob = new Blob([bytes.buffer], { type: "application/pdf" });
    const nextUrl = URL.createObjectURL(blob);
    setPdfBlobUrl(nextUrl);
    return () => {
      URL.revokeObjectURL(nextUrl);
      setPdfBlobUrl(null);
    };
  }, [open, viewMode]);

  const filteredChapters = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return WORKPULSE_MANUAL_CHAPTERS;
    return WORKPULSE_MANUAL_CHAPTERS.filter((ch) => {
      const hay = [
        ch.number,
        ch.title,
        ch.subtitle,
        ch.access,
        ch.navigation,
        ch.summary ?? "",
        ...ch.subsections.flatMap((s) => [
          s.heading,
          s.paragraph ?? "",
          ...(s.steps?.flatMap((st) => [st.title, st.detail]) ?? []),
          ...(s.bullets?.flatMap((b) => [b.lead, b.text]) ?? []),
          s.callout?.title ?? "",
          s.callout?.body ?? "",
          ...(s.table?.rows.flat() ?? []),
        ]),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [searchQuery]);

  const activeChapter =
    filteredChapters[selectedChapter] ?? filteredChapters[0] ?? WORKPULSE_MANUAL_CHAPTERS[0]!;

  async function handleDownload() {
    setDownloading(true);
    try {
      await downloadWorkpulseManualPdf();
      toast.success("Workpulse User Manual PDF downloaded.");
    } catch {
      toast.error("Could not generate the Workpulse User Manual PDF.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl h-[86vh] flex flex-col gap-0 p-0 overflow-hidden">
        <DialogHeader className="border-b border-border bg-[#2D0029] px-5 py-4 text-white">
          <div className="flex flex-wrap items-center justify-between gap-3 pr-8">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#5B00A3] text-amber-300 ring-1 ring-amber-400/40">
                <BookOpen className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base font-bold text-white">
                  Workpulse User &amp; Operations Manual
                </DialogTitle>
                <DialogDescription className="text-xs text-purple-200/90">
                  Complete step-by-step guide across all 15 Workpulse modules, roles, and workflows
                </DialogDescription>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg bg-white/10 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode("reader")}
                  className={cn(
                    "rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                    viewMode === "reader"
                      ? "bg-white text-[#2D0029]"
                      : "text-purple-100 hover:text-white",
                  )}
                >
                  Interactive Reader
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("pdf")}
                  className={cn(
                    "rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer",
                    viewMode === "pdf"
                      ? "bg-white text-[#2D0029]"
                      : "text-purple-100 hover:text-white",
                  )}
                >
                  PDF Preview
                </button>
              </div>

              <Button
                type="button"
                size="sm"
                onClick={() => void handleDownload()}
                disabled={downloading}
                className="gap-1.5 bg-[#F59E0B] text-[#2D0029] hover:bg-amber-400 font-semibold"
              >
                {downloading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Download PDF
              </Button>
            </div>
          </div>
        </DialogHeader>

        {viewMode === "pdf" ? (
          <div className="flex-1 bg-muted/40 flex flex-col min-h-0">
            <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-primary" />
                If your browser restricts embedded PDF previews, switch to Interactive Reader or
                click Download PDF above.
              </span>
            </div>
            {pdfBlobUrl ? (
              <iframe
                title="Workpulse User Manual PDF"
                src={pdfBlobUrl}
                className="h-full w-full flex-1 border-0 bg-zinc-200"
              />
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Preparing Workpulse PDF...
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col md:flex-row">
            {/* Chapter Sidebar */}
            <div className="w-full md:w-72 shrink-0 border-b md:border-b-0 md:border-r border-border bg-[#F5F0FC]/60 flex flex-col min-h-0">
              <div className="p-3 border-b border-border/70">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setSelectedChapter(0);
                    }}
                    placeholder="Search modules or steps..."
                    className="h-8 pl-8 text-xs bg-background"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-2 space-y-1 max-h-44 md:max-h-none">
                {filteredChapters.length === 0 ? (
                  <p className="px-3 py-4 text-xs text-muted-foreground text-center">
                    No matching chapters found.
                  </p>
                ) : (
                  filteredChapters.map((ch, idx) => {
                    const isActive = ch.number === activeChapter.number;
                    return (
                      <button
                        key={ch.number}
                        type="button"
                        onClick={() => setSelectedChapter(idx)}
                        className={cn(
                          "w-full rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer flex items-start gap-2.5",
                          isActive
                            ? "bg-[#5B00A3] text-white shadow-xs"
                            : "hover:bg-[#EDE2FC] text-foreground",
                        )}
                      >
                        <span
                          className={cn(
                            "mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums",
                            isActive
                              ? "bg-amber-400 text-[#2D0029]"
                              : "bg-[#EDE2FC] text-[#5B00A3]",
                          )}
                        >
                          {ch.number}
                        </span>
                        <span className="text-xs font-medium leading-snug line-clamp-2">
                          {ch.title}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Chapter Content */}
            <div className="flex-1 overflow-y-auto p-5 md:p-6 space-y-5 bg-background">
              <div className="rounded-2xl border border-[#DDCDF2] bg-[#F5F0FC] p-4 border-l-4 border-l-[#5B00A3]">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-[#5B00A3] px-2 py-0.5 text-[11px] font-bold text-white">
                    CHAPTER {activeChapter.number}
                  </span>
                  <span className="text-[11px] font-semibold text-[#8A007E]">
                    Access: {activeChapter.access}
                  </span>
                </div>
                <h2 className="mt-2 text-lg font-bold text-[#2D0029]">{activeChapter.title}</h2>
                <p className="mt-0.5 text-xs text-[#5B5670]">{activeChapter.subtitle}</p>
                <p className="mt-2 text-[11px] font-medium text-[#5B00A3]">
                  Navigation: {activeChapter.navigation}
                </p>
              </div>

              {activeChapter.summary && (
                <p className="text-sm text-foreground/90 leading-relaxed">
                  {activeChapter.summary}
                </p>
              )}

              {activeChapter.subsections.map((sub) => (
                <div key={sub.heading} className="space-y-3">
                  <h3 className="border-b border-[#DDCDF2] pb-1.5 text-sm font-bold text-[#5B00A3]">
                    {sub.heading}
                  </h3>

                  {sub.paragraph && (
                    <p className="text-sm text-foreground/90 leading-relaxed">{sub.paragraph}</p>
                  )}

                  {sub.steps && (
                    <ol className="space-y-2.5">
                      {sub.steps.map((step, i) => (
                        <li
                          key={step.title}
                          className="flex items-start gap-3 rounded-xl border border-border/80 bg-card p-3"
                        >
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#5B00A3] text-xs font-bold text-white">
                            {i + 1}
                          </span>
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-sm font-semibold text-foreground">{step.title}</p>
                            <p className="text-xs text-muted-foreground leading-relaxed">
                              {step.detail}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}

                  {sub.bullets && (
                    <ul className="space-y-2">
                      {sub.bullets.map((b) => (
                        <li
                          key={b.lead}
                          className="flex items-start gap-2.5 text-xs text-foreground leading-relaxed"
                        >
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8A007E]" />
                          <span>
                            <strong className="text-[#2D0029]">{b.lead}: </strong>
                            <span className="text-muted-foreground">{b.text}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {sub.table && (
                    <div className="overflow-x-auto rounded-xl border border-[#DDCDF2]">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-[#5B00A3] text-white">
                            {sub.table.headers.map((h) => (
                              <th key={h} className="px-3 py-2 font-semibold">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sub.table.rows.map((row, rIdx) => (
                            <tr
                              key={row[0] ?? rIdx}
                              className={rIdx % 2 === 1 ? "bg-[#F5F0FC]/70" : "bg-card"}
                            >
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className={cn(
                                    "px-3 py-2 align-top border-t border-[#DDCDF2]",
                                    cIdx === 0
                                      ? "font-semibold text-[#2D0029] whitespace-nowrap"
                                      : "text-muted-foreground",
                                  )}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {sub.callout && (
                    <div
                      className={cn(
                        "rounded-xl border p-3.5 border-l-4",
                        sub.callout.kind === "formula"
                          ? "border-[#DDCDF2] border-l-[#5B00A3] bg-[#F5F0FC]"
                          : "border-sky-200 border-l-sky-500 bg-sky-50/70",
                      )}
                    >
                      <div className="flex items-center gap-2 text-xs font-bold text-[#5B00A3]">
                        {sub.callout.kind === "formula" ? (
                          <Calculator className="h-3.5 w-3.5" />
                        ) : (
                          <Info className="h-3.5 w-3.5 text-sky-600" />
                        )}
                        <span>{sub.callout.title}</span>
                      </div>
                      <p className="mt-1.5 whitespace-pre-line text-xs text-foreground/90 leading-relaxed">
                        {sub.callout.body}
                      </p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
