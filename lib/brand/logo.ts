// The company logo for server-made PDFs (quotation, design report): public/brand/evergreen-logo-print.png, the
// logo flattened on white. Read once; null when the file is missing (the PDFs then print the company name).
import fs from "node:fs";
import path from "node:path";

let cache: Buffer | null | undefined;
export function printLogo(): Buffer | null {
  if (cache !== undefined) return cache;
  try { cache = fs.readFileSync(path.join(process.cwd(), "public", "brand", "evergreen-logo-print.png")); } catch { cache = null; }
  return cache;
}
/** Width ÷ height of the logo. */
export const LOGO_ASPECT = 1000 / 763;
