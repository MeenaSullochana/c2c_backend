import { z } from 'zod';

export const MAX_IMPORT_ROWS = 5000;

const rowSchema = z.object({
  bankName: z.string().trim().min(1).max(120),
  companyName: z.string().trim().min(1).max(160),
  companyCategory: z.string().trim().min(1).max(80),
});

export type CompanyRow = z.infer<typeof rowSchema>;

export type PreparedCompanyRow = CompanyRow & {
  /** Spreadsheet row number (header = row 1). */
  row: number;
  bankKey: string;
  companyKey: string;
};

export type ImportRowError = { row: number; message: string };

export function cleanText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** Case/spacing-insensitive key, so "HDFC  Bank" and "hdfc bank" are the same bank. */
export function normalizeKey(value: string): string {
  return cleanText(value).toLowerCase();
}

export function prepareCompanyRow(input: unknown, row: number): PreparedCompanyRow | null {
  const parsed = rowSchema.safeParse(input);
  if (!parsed.success) {
    return null;
  }
  const bankName = cleanText(parsed.data.bankName);
  const companyName = cleanText(parsed.data.companyName);
  const companyCategory = cleanText(parsed.data.companyCategory);
  return {
    row,
    bankName,
    companyName,
    companyCategory,
    bankKey: normalizeKey(bankName),
    companyKey: normalizeKey(companyName),
  };
}

/**
 * Validates uploaded rows. The same bank + company appearing twice in one file keeps the
 * last occurrence, so the final sheet wins.
 */
export function prepareImportRows(rows: unknown[]): {
  valid: PreparedCompanyRow[];
  errors: ImportRowError[];
  duplicatesInFile: number;
} {
  const errors: ImportRowError[] = [];
  const byKey = new Map<string, PreparedCompanyRow>();
  let duplicatesInFile = 0;

  rows.forEach((input, index) => {
    // The admin page sends the original sheet row number (blank rows are skipped client-side).
    const sentRow =
      typeof input === 'object' && input !== null && 'row' in input
        ? Number((input as { row: unknown }).row)
        : NaN;
    const row = Number.isInteger(sentRow) && sentRow >= 2 ? sentRow : index + 2;
    const prepared = prepareCompanyRow(input, row);
    if (!prepared) {
      errors.push({ row, message: 'company.row_invalid' });
      return;
    }
    const key = `${prepared.bankKey}|${prepared.companyKey}`;
    if (byKey.has(key)) {
      duplicatesInFile += 1;
    }
    byKey.set(key, prepared);
  });

  return { valid: [...byKey.values()], errors, duplicatesInFile };
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
