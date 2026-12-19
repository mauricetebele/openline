/** Trim scanner payloads and drop control characters some barcode wedges append. */
export function normalizeScan(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim()
}
