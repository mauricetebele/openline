/**
 * UPC-A helpers for the blank UPC bank.
 * A valid code is 12 digits whose last digit is the GS1 check digit.
 */

export function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, '')
}

/** GS1 check digit for the first 11 digits of a UPC-A. */
export function upcACheckDigit(body11: string): number | null {
  if (!/^\d{11}$/.test(body11)) return null
  let sum = 0
  for (let i = 0; i < 11; i++) {
    const n = body11.charCodeAt(i) - 48
    sum += i % 2 === 0 ? n * 3 : n
  }
  return (10 - (sum % 10)) % 10
}

export function isValidUpcA(raw: string): boolean {
  const upc = digitsOnly(raw)
  if (!/^\d{12}$/.test(upc)) return false
  const expected = upcACheckDigit(upc.slice(0, 11))
  return expected !== null && expected === upc.charCodeAt(11) - 48
}

export function normalizeUpcA(raw: string): string | null {
  const upc = digitsOnly(raw)
  return isValidUpcA(upc) ? upc : null
}

export interface ParsedUpcImport {
  valid: string[]
  invalid: { raw: string; reason: string }[]
  duplicatesInFile: string[]
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++ }
        else quoted = false
      } else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',' || ch === '\t' || ch === ';') { cells.push(cur); cur = '' }
    else cur += ch
  }
  cells.push(cur)
  return cells.map(c => c.trim())
}

function looksLikeHeader(cell: string): boolean {
  return /^(upc|upc-a|upca|barcode|code|ean)$/i.test(cell.trim())
}

/**
 * Parse pasted text or a CSV. One UPC per line, or the first non-empty cell of
 * each CSV row. Dedupes within the file; callers still dedupe against the bank.
 */
export function parseUpcImport(text: string): ParsedUpcImport {
  const valid: string[] = []
  const invalid: { raw: string; reason: string }[] = []
  const duplicatesInFile: string[] = []
  const seen = new Set<string>()

  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const cells = splitCsvLine(trimmed)
    const raw = cells.find(c => c.length > 0) ?? ''
    if (!raw || looksLikeHeader(raw)) continue

    const digits = digitsOnly(raw)
    if (digits.length !== 12) {
      invalid.push({ raw, reason: 'UPC-A must be 12 digits' })
      continue
    }
    if (!isValidUpcA(digits)) {
      invalid.push({ raw, reason: 'Invalid UPC-A check digit' })
      continue
    }
    if (seen.has(digits)) {
      duplicatesInFile.push(digits)
      continue
    }
    seen.add(digits)
    valid.push(digits)
  }

  return { valid, invalid, duplicatesInFile }
}
