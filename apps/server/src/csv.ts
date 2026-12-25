import { HttpError } from './http.js';

/** Reads complete CSV records, including quoted separators and embedded newlines. */
export function readCsvRows(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const finish = () => {
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
    row = []; cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell.trim()) quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      finish();
    } else cell += ch;
  }
  if (quoted) throw new HttpError(400, 'CSV_INVALID', 'CSV 中有未闭合的引号，没有写入数据');
  finish();
  return rows;
}
