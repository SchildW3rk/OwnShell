// Only use driver-provided numbers. Parsing strings would also pick up codes like "001".
export function numericColumns(
  columns: string[],
  rows: Record<string, unknown>[],
  keys: string[] = []
) {
  return new Set(
    columns.filter((column) => {
      if (keys.includes(column) || /(^|_)id$/i.test(column) || /[a-z](Id|ID)$/.test(column))
        return false;
      const value = rows.find((row) => row[column] != null)?.[column];
      return typeof value === 'number' || typeof value === 'bigint';
    })
  );
}
