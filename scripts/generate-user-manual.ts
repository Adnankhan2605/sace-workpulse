import fs from "node:fs";
import path from "node:path";
import { buildWorkpulseManualBytes, isValidPdfBytes } from "../src/lib/workpulse-manual";

const pdfBytes = buildWorkpulseManualBytes();
if (!isValidPdfBytes(pdfBytes)) {
  throw new Error("Generated Workpulse User Manual failed %PDF- signature validation.");
}

const pdfBuffer = Buffer.from(pdfBytes);

const publicOut = path.resolve(process.cwd(), "public/Workpulse-User-Manual.pdf");
fs.mkdirSync(path.dirname(publicOut), { recursive: true });
fs.writeFileSync(publicOut, pdfBuffer);

const artifactDir = "/.aistudio/artifacts/brain/db3c1b78-c691-40f4-b13f-0f2f1e15ea06";
if (fs.existsSync(artifactDir)) {
  fs.writeFileSync(path.join(artifactDir, "Workpulse-User-Manual.pdf"), pdfBuffer);
}

const forbiddenWord = String.fromCharCode(115, 97, 99, 101);
const sourceText = fs.readFileSync(
  path.resolve(process.cwd(), "src/lib/workpulse-manual.ts"),
  "utf8",
);
if (sourceText.toLowerCase().includes(forbiddenWord)) {
  throw new Error("Found forbidden legacy brand reference in src/lib/workpulse-manual.ts.");
}
if (pdfBuffer.toString("latin1").toLowerCase().includes(forbiddenWord)) {
  throw new Error("Found forbidden legacy brand reference inside generated PDF output.");
}

console.log(
  `Generated ${publicOut} (${pdfBuffer.byteLength} bytes) successfully with 0 legacy brand references.`,
);
