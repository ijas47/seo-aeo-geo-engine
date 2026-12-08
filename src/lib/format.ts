export function formatTable(
  headers: string[],
  rows: Array<Array<string | number | boolean | undefined | null>>,
  options: { maxWidth?: number } = {},
): string {
  const maxWidth = options.maxWidth ?? 42;
  const stringRows = rows.map((row) =>
    headers.map((_, index) => truncate(stringify(row[index]), maxWidth)),
  );
  const widths = headers.map((header, index) => {
    let width = header.length;
    for (const row of stringRows) {
      const cell = row[index] ?? "";
      if (cell.length > width) {
        width = cell.length;
      }
    }
    return Math.min(width, maxWidth);
  });

  const line = (cells: string[]): string =>
    cells.map((cell, index) => pad(cell, widths[index] ?? maxWidth)).join("  ");

  const divider = widths.map((width) => "-".repeat(width)).join("  ");
  return [line(headers), divider, ...stringRows.map((row) => line(row))].join("\n");
}

export function formatKeyValues(pairs: Array<[string, string | number | boolean | undefined | null]>): string {
  const width = pairs.reduce((max, [key]) => Math.max(max, key.length), 0);
  return pairs
    .map(([key, value]) => `${pad(key, width)}  ${stringify(value)}`)
    .join("\n");
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function printText(value: string): void {
  process.stdout.write(`${value.trimEnd()}\n`);
}

function stringify(value: string | number | boolean | undefined | null): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "yes" : "no";
  }
  return String(value).replace(/\s+/g, " ").trim();
}

function truncate(value: string, maxWidth: number): string {
  if (value.length <= maxWidth) {
    return value;
  }
  if (maxWidth <= 1) {
    return value.slice(0, maxWidth);
  }
  return `${value.slice(0, maxWidth - 1)}…`;
}

function pad(value: string, width: number): string {
  if (value.length >= width) {
    return value;
  }
  return `${value}${" ".repeat(width - value.length)}`;
}
