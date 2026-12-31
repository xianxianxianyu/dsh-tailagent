export interface TableData {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function escapeCsvCell(value: string): string {
  const normalized = value.replace(/\r?\n/g, ' ').trim();
  if (/[",\n\r]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

export function tableDataToCsv(data: TableData): string {
  const lines: string[] = [];
  if (data.headers.length > 0) {
    lines.push(data.headers.map(escapeCsvCell).join(','));
  }
  for (const row of data.rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

export function tableDataToMarkdown(data: TableData): string {
  const colCount = Math.max(
    data.headers.length,
    ...data.rows.map((r) => r.length),
  );
  if (colCount === 0) return '';

  const padRow = (cells: readonly string[]): string[] =>
    Array.from({ length: colCount }, (_, i) => escapeMarkdownCell(cells[i] ?? ''));

  const head = padRow(data.headers);
  const sep = Array.from({ length: colCount }, () => '---');
  const lines = [
    `| ${head.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...data.rows.map((row) => `| ${padRow(row).join(' | ')} |`),
  ];
  return lines.join('\n');
}

export function extractTableDataFromElement(tableEl: HTMLTableElement): TableData {
  const headers: string[] = [];
  const rows: string[][] = [];

  const theadRows = tableEl.tHead ? Array.from(tableEl.tHead.rows) : [];
  if (theadRows.length > 0) {
    const firstHead = theadRows[0]!;
    for (const cell of Array.from(firstHead.cells)) {
      headers.push((cell.textContent ?? '').trim());
    }
  }

  const bodyRows: HTMLTableRowElement[] = [];
  for (const tbody of Array.from(tableEl.tBodies)) {
    bodyRows.push(...Array.from(tbody.rows));
  }

  if (headers.length === 0 && bodyRows.length > 0) {
    const first = bodyRows.shift()!;
    for (const cell of Array.from(first.cells)) {
      headers.push((cell.textContent ?? '').trim());
    }
  }

  for (const tr of bodyRows) {
    rows.push(Array.from(tr.cells).map((c) => (c.textContent ?? '').trim()));
  }

  return { headers, rows };
}

export interface ParsedDataTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function stringifyCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Parse a JSON payload (either array of flat objects or `{ columns, rows }`) into a
 * tabular structure for `data-table` fences or JSON table view toggle.
 */
export function parseTabularJson(parsed: unknown): ParsedDataTable | null {
  if (Array.isArray(parsed)) {
    if (parsed.length === 0 || parsed.length > 500) return null;
    if (!parsed.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))) {
      return null;
    }
    const columns: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed as Record<string, unknown>[]) {
      for (const key of Object.keys(item)) {
        if (!seen.has(key)) {
          seen.add(key);
          columns.push(key);
        }
      }
    }
    if (columns.length === 0 || columns.length > 32) return null;
    const rows = (parsed as Record<string, unknown>[]).map((item) =>
      columns.map((col) => stringifyCellValue(item[col])),
    );
    return { columns, rows };
  }

  if (parsed !== null && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.columns) && Array.isArray(obj.rows)) {
      const columns = obj.columns
        .map((c) => (typeof c === 'string' ? c.trim() : ''))
        .filter(Boolean);
      if (columns.length === 0 || columns.length > 32 || obj.rows.length > 500) return null;
      const rows: string[][] = [];
      for (const rawRow of obj.rows) {
        if (Array.isArray(rawRow)) {
          rows.push(columns.map((_, idx) => stringifyCellValue(rawRow[idx])));
        } else if (rawRow !== null && typeof rawRow === 'object') {
          const rec = rawRow as Record<string, unknown>;
          rows.push(columns.map((col) => stringifyCellValue(rec[col])));
        } else {
          return null;
        }
      }
      return { columns, rows };
    }
  }

  return null;
}
