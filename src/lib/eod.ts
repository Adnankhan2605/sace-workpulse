import jsPDF from "jspdf";
import type { EodReport, User } from "./types";

export type EodPeriod = "all" | "daily" | "weekly" | "monthly" | "quarterly";

export const EOD_PERIODS: EodPeriod[] = ["all", "daily", "weekly", "monthly", "quarterly"];

export function eodPeriodLabel(p: EodPeriod): string {
  return p === "all"
    ? "All Reports"
    : p === "daily"
      ? "Today / Daily"
      : p === "weekly"
        ? "This Week"
        : p === "monthly"
          ? "This Month"
          : "This Quarter";
}

function startOfPeriod(period: EodPeriod, ref = new Date()): Date {
  const d = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  switch (period) {
    case "all":
      return new Date(2020, 0, 1);
    case "daily":
      return d;
    case "weekly": {
      const day = d.getDay();
      const diff = day === 0 ? 6 : day - 1; // week starts Monday
      d.setDate(d.getDate() - diff);
      return d;
    }
    case "monthly":
      return new Date(ref.getFullYear(), ref.getMonth(), 1);
    case "quarterly":
      return new Date(ref.getFullYear(), Math.floor(ref.getMonth() / 3) * 3, 1);
  }
}

const key = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function filterEodByPeriod(
  reports: EodReport[],
  period: EodPeriod,
  ref = new Date(),
): EodReport[] {
  if (period === "all") {
    return [...reports].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  const from = key(startOfPeriod(period, ref));
  const to = key(ref);
  return reports
    .filter((r) => r.date >= from && r.date <= to)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function periodRangeLabel(period: EodPeriod, ref = new Date()): string {
  if (period === "all") return "All submitted records";
  const from = startOfPeriod(period, ref);
  const fmt = (d: Date) =>
    d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
  return period === "daily" ? fmt(ref) : `${fmt(from)} – ${fmt(ref)}`;
}

export function filterEodByDateRange(
  reports: EodReport[],
  fromDate?: string,
  toDate?: string,
): EodReport[] {
  const cleanFrom = (fromDate ?? "").trim();
  const cleanTo = (toDate ?? "").trim();
  if (!cleanFrom && !cleanTo) {
    return [...reports].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }
  return reports
    .filter((r) => {
      const recordDate = (r.date ?? "").slice(0, 10);
      if (cleanFrom && recordDate < cleanFrom) return false;
      if (cleanTo && recordDate > cleanTo) return false;
      return true;
    })
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

export function formatCustomDateRangeLabel(fromDate?: string, toDate?: string): string | null {
  const cleanFrom = (fromDate ?? "").trim();
  const cleanTo = (toDate ?? "").trim();
  if (!cleanFrom && !cleanTo) return null;
  if (cleanFrom && cleanTo) {
    return cleanFrom === cleanTo ? `Date: ${cleanFrom}` : `From ${cleanFrom} to ${cleanTo}`;
  }
  if (cleanFrom) return `From ${cleanFrom} onwards`;
  return `Up to ${cleanTo}`;
}

export function downloadEodPdf({
  title,
  subtitle,
  reports,
  users,
  fromDate,
  toDate,
}: {
  title: string;
  subtitle: string;
  reports: EodReport[];
  users: User[];
  fromDate?: string;
  toDate?: string;
}) {
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 48;
  let y = margin;

  const line = (text: string, size = 10, style: "normal" | "bold" = "normal", gap = 15) => {
    doc.setFont("helvetica", style);
    doc.setFontSize(size);
    const chunks = doc.splitTextToSize(text, pageWidth - margin * 2) as string[];
    for (const chunk of chunks) {
      if (y > pageHeight - margin) {
        doc.addPage();
        y = margin;
      }
      doc.text(chunk, margin, y);
      y += gap;
    }
  };

  const cleanFrom = (fromDate ?? "").trim();
  const cleanTo = (toDate ?? "").trim();
  const customRangeLabel = formatCustomDateRangeLabel(cleanFrom, cleanTo);
  const totalHours =
    Math.round(reports.reduce((sum, r) => sum + (Number(r.hours) || 0), 0) * 10) / 10;

  line("SACE Portal — EOD Reports", 16, "bold", 22);
  line(title, 12, "bold", 18);
  line(subtitle, 9, "normal", 16);
  if (customRangeLabel) {
    line(
      `Selected Date Range: ${customRangeLabel} · Total Records: ${reports.length} · Total Hours: ${totalHours}h`,
      9.5,
      "bold",
      20,
    );
  } else {
    line(`Total Records: ${reports.length} · Total Hours: ${totalHours}h`, 9, "normal", 20);
  }

  if (reports.length === 0) {
    line("No EOD reports found for this period.", 10);
  }

  for (const r of reports) {
    const user = users.find((u) => u.id === r.userId);
    y += 6;
    line(`${user?.fullName ?? "Unknown"} — ${r.date} · ${r.hours}h`, 11, "bold", 16);
    line(`Worked on: ${r.worked || "—"}`);
    line(`Completed: ${r.completed || "—"}`);
    line(`Blockers: ${r.blockers || "None"}`);
    doc.setDrawColor(220);
    if (y < pageHeight - margin) {
      doc.line(margin, y, pageWidth - margin, y);
      y += 10;
    }
  }

  const baseSlug = title
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  const rangeSlug =
    cleanFrom || cleanTo
      ? `-${cleanFrom ? `from-${cleanFrom}` : ""}${cleanFrom && cleanTo ? "-" : ""}${cleanTo ? `to-${cleanTo}` : ""}`
      : "";
  doc.save(`${baseSlug}${rangeSlug}.pdf`);
}
