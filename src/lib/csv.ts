export function parseCsv(text: string): Record<string, string>[] {
  const rows = parseCsvRows(stripBom(text));
  const header = rows[0];
  if (header === undefined || header.length === 0) {
    return [];
  }
  const keys = header.map((cell) => normalizeHeader(cell));
  const records: Record<string, string>[] = [];
  for (const row of rows.slice(1)) {
    if (row.every((cell) => cell.trim().length === 0)) {
      continue;
    }
    const record: Record<string, string> = {};
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      if (key === undefined || key.length === 0) {
        continue;
      }
      record[key] = row[index] ?? "";
    }
    records.push(record);
  }
  return records;
}

export function parseNumber(value: string | number | undefined): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (value === undefined) {
    return 0;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  const percent = trimmed.endsWith("%");
  const numeric = Number(trimmed.replace(/%/g, "").replace(/,/g, ""));
  if (!Number.isFinite(numeric)) {
    return 0;
  }
  if (percent) {
    return numeric / 100;
  }
  return numeric;
}

export function normalizeHeader(value: string): string {
  const key = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (key === "top queries" || key === "query" || key === "queries") {
    return "query";
  }
  if (
    key === "top pages" ||
    key === "page" ||
    key === "pages" ||
    key === "url" ||
    key === "landing page" ||
    key === "landing_page"
  ) {
    return "page";
  }
  if (key === "clicks") {
    return "clicks";
  }
  if (key === "impressions" || key === "impr") {
    return "impressions";
  }
  if (key === "ctr" || key === "click through rate" || key === "click-through rate") {
    return "ctr";
  }
  if (key === "position" || key === "avg. position" || key === "average position") {
    return "position";
  }
  if (key === "date" || key === "day") {
    return "date";
  }
  if (key === "session source" || key === "source" || key === "session_source") {
    return "source";
  }
  if (key === "session medium" || key === "medium" || key === "session_medium") {
    return "medium";
  }
  if (key === "sessions" || key === "session") {
    return "sessions";
  }
  if (
    key === "session default channel group" ||
    key === "default channel group" ||
    key === "channel" ||
    key === "channel group"
  ) {
    return "channel";
  }
  if (key === "page referrer" || key === "referrer" || key === "page_referrer") {
    return "referrer";
  }
  if (key === "keyword" || key === "keywords" || key === "seed") {
    return "keyword";
  }
  if (key === "people also ask" || key === "paa" || key === "people_also_ask") {
    return "people_also_ask";
  }
  if (key === "related" || key === "related keywords") {
    return "related";
  }
  if (key === "path" || key === "pathname") {
    return "path";
  }
  if (key === "volume" || key === "search volume" || key === "avg monthly searches") {
    return "volume";
  }
  if (key === "difficulty" || key === "kd" || key === "keyword difficulty") {
    return "difficulty";
  }
  if (key === "intent" || key === "search intent") {
    return "intent";
  }
  if (key === "conversions" || key === "converted" || key === "goals") {
    return "conversions";
  }
  if (key === "visitors" || key === "users" || key === "unique visitors") {
    return "visitors";
  }
  if (key === "event" || key === "event name") {
    return "event";
  }
  if (key === "contact" || key === "email" || key === "editor") {
    return "contact";
  }
  if (key === "old url" || key === "destination" || key === "target url") {
    return "old_url";
  }
  if (key === "referring page" || key === "source page") {
    return "source_page";
  }
  return key.replace(/[^a-z0-9]+/g, "_");
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  const pushCell = (): void => {
    row.push(cell);
    cell = "";
  };
  const pushRow = (): void => {
    pushCell();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === "," || char === "\t") {
      pushCell();
      continue;
    }
    if (char === "\n") {
      pushRow();
      continue;
    }
    if (char === "\r") {
      continue;
    }
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    pushRow();
  }
  return rows;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function toCsv(
  headers: string[],
  rows: ReadonlyArray<Record<string, unknown>>,
): string {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(headers.map((header) => csvEscape(row[header])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function csvEscape(value: unknown): string {
  const text = value === undefined || value === null ? "" : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
