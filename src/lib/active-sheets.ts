/**
 * ActiveSheets — shared in-app spreadsheets.
 *
 * Pure helpers for access control, cell-level merge, clipboard paste, and
 * detecting a missing production table (SQL is applied by hand; the app must
 * not crash if the code is deployed first).
 */
import { hasRole } from '@/lib/auth-helpers'
import type { AuthUser } from '@/lib/get-auth-user'

export const ACTIVE_SHEET_ROLES = ['ADMIN', 'EMPLOYEE'] as const

export const DEFAULT_ROW_COUNT = 40
export const DEFAULT_COL_COUNT = 8
export const MAX_ROW_COUNT = 1_000_000
export const MAX_COL_COUNT = 50
export const MAX_SHEET_NAME = 120
export const MAX_CELL_VALUE = 4000
export const MAX_CELL_FORMAT = 600
export const MAX_PATCHES_PER_SAVE = 5000
export const PRESENCE_WINDOW_MS = 12_000
export const POLL_INTERVAL_MS = 1000
export const AUTOSAVE_DEBOUNCE_MS = 350

export type ActiveSheetSharePermission = 'VIEW' | 'EDIT'
export type ActiveSheetAccess = 'OWNER' | 'EDIT' | 'VIEW'

export type SheetShareRef = {
  userId: string
  permission: ActiveSheetSharePermission
}

export type SheetAccessInput = {
  ownerId: string
  shares: SheetShareRef[]
}

export type CellPatch = {
  row: number
  col: number
  value: string
  // undefined = leave the cell's existing format untouched (plain text edit);
  // null = clear formatting; string = a JSON-encoded CellFormat.
  format?: string | null
}

export type StoredCell = {
  row: number
  col: number
  value: string
  format: string | null
  version: number
  updatedAt: number
  updatedById: string | null
}

export function cellKey(row: number, col: number): string {
  return `${row}:${col}`
}

export function canUseActiveSheets(
  user: Pick<AuthUser, 'role' | 'secondaryRoles'> | { role: string; secondaryRoles?: string[] | null },
): boolean {
  return ACTIVE_SHEET_ROLES.some((role) => hasRole(user, role))
}

export function sheetAccessForUser(userId: string, sheet: SheetAccessInput): ActiveSheetAccess | null {
  if (sheet.ownerId === userId) return 'OWNER'
  const share = sheet.shares.find((s) => s.userId === userId)
  if (!share) return null
  return share.permission === 'EDIT' ? 'EDIT' : 'VIEW'
}

export function canViewSheet(userId: string, sheet: SheetAccessInput): boolean {
  return sheetAccessForUser(userId, sheet) != null
}

export function canEditSheet(userId: string, sheet: SheetAccessInput): boolean {
  const access = sheetAccessForUser(userId, sheet)
  return access === 'OWNER' || access === 'EDIT'
}

export function canManageSheet(userId: string, sheet: SheetAccessInput): boolean {
  return sheet.ownerId === userId
}

export function normalizeSheetName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim().replace(/\s+/g, ' ')
  if (!name || name.length > MAX_SHEET_NAME) return null
  return name
}

export function clampGridSize(rowCount: number, colCount: number): { rowCount: number; colCount: number } {
  return {
    rowCount: Math.min(MAX_ROW_COUNT, Math.max(1, Math.floor(rowCount) || DEFAULT_ROW_COUNT)),
    colCount: Math.min(MAX_COL_COUNT, Math.max(1, Math.floor(colCount) || DEFAULT_COL_COUNT)),
  }
}

export function colLabel(index: number): string {
  let n = index + 1
  let label = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    label = String.fromCharCode(65 + rem) + label
    n = Math.floor((n - 1) / 26)
  }
  return label
}

export function isValidCellCoord(row: number, col: number, rowCount: number, colCount: number): boolean {
  return Number.isInteger(row) && Number.isInteger(col)
    && row >= 0 && col >= 0
    && row < rowCount && col < colCount
}

export function sanitizeCellValue(raw: unknown): string {
  if (raw == null) return ''
  const value = String(raw)
  return value.length > MAX_CELL_VALUE ? value.slice(0, MAX_CELL_VALUE) : value
}

/** A JSON-encoded cell format string, length-capped; null (or empty "{}") clears. */
export function sanitizeCellFormat(raw: unknown): string | null {
  if (raw == null) return null
  const value = String(raw)
  if (!value || value === '{}' || value.length > MAX_CELL_FORMAT) return null
  try { if (!Object.keys(JSON.parse(value)).length) return null } catch { return null }
  return value
}

export function parseCellPatches(
  raw: unknown,
  rowCount: number,
  colCount: number,
): { ok: true; patches: CellPatch[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: 'patches must be an array' }
  if (raw.length > MAX_PATCHES_PER_SAVE) return { ok: false, error: 'Too many cell changes in one save' }
  const patches: CellPatch[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Invalid cell patch' }
    const row = Number((item as CellPatch).row)
    const col = Number((item as CellPatch).col)
    if (!isValidCellCoord(row, col, rowCount, colCount)) {
      return { ok: false, error: `Cell (${row}, ${col}) is outside the sheet` }
    }
    const key = cellKey(row, col)
    const value = sanitizeCellValue((item as CellPatch).value)
    const hasFormat = Object.prototype.hasOwnProperty.call(item, 'format')
    const patch: CellPatch = hasFormat
      ? { row, col, value, format: sanitizeCellFormat((item as CellPatch).format) }
      : { row, col, value }
    if (seen.has(key)) {
      const idx = patches.findIndex((p) => p.row === row && p.col === col)
      if (idx >= 0) patches[idx] = patch
    } else {
      seen.add(key)
      patches.push(patch)
    }
  }
  return { ok: true, patches }
}

/**
 * Apply cell patches onto a sparse cell map.
 * Edits to different cells never overwrite each other. Same-cell writes are
 * last-write-wins. An empty value removes the stored cell.
 */
export function applyCellPatches(
  existing: StoredCell[],
  patches: CellPatch[],
  opts: { now: number; userId: string; startVersion: number },
): {
  cells: StoredCell[]
  deleted: Array<{ row: number; col: number }>
  nextVersion: number
  changed: StoredCell[]
} {
  const map = new Map<string, StoredCell>()
  for (const cell of existing) map.set(cellKey(cell.row, cell.col), { ...cell })

  let version = opts.startVersion
  const changed: StoredCell[] = []
  const deleted: Array<{ row: number; col: number }> = []

  for (const patch of patches) {
    const key = cellKey(patch.row, patch.col)
    const prev = map.get(key)
    // format undefined on a patch means "leave the existing format".
    const nextFormat = patch.format === undefined ? (prev?.format ?? null) : patch.format
    if ((prev?.value ?? '') === patch.value && (prev?.format ?? null) === nextFormat) continue
    version += 1
    if (patch.value === '' && !nextFormat) {
      if (prev) {
        map.delete(key)
        deleted.push({ row: patch.row, col: patch.col })
      }
      continue
    }
    const next: StoredCell = {
      row: patch.row,
      col: patch.col,
      value: patch.value,
      format: nextFormat,
      version,
      updatedAt: opts.now,
      updatedById: opts.userId,
    }
    map.set(key, next)
    changed.push(next)
  }

  return {
    cells: Array.from(map.values()),
    deleted,
    nextVersion: version,
    changed,
  }
}

/**
 * Merge a remote snapshot into local cells without dropping unsaved local edits
 * on other cells. The cell currently being typed, and any cell with a pending
 * local patch, keep the local value.
 */
export function mergeRemoteCells(
  local: Record<string, string>,
  remote: Array<{ row: number; col: number; value: string }>,
  opts: { pendingKeys: Iterable<string>; editingKey?: string | null },
): Record<string, string> {
  const pending = new Set(opts.pendingKeys)
  if (opts.editingKey) pending.add(opts.editingKey)
  const next = { ...local }
  for (const cell of remote) {
    const key = cellKey(cell.row, cell.col)
    if (pending.has(key)) continue
    if (cell.value === '') delete next[key]
    else next[key] = cell.value
  }
  return next
}

/** Parse clipboard text from Excel, a scanner dump, or a CSV column. */
export function parseClipboardGrid(text: string): string[][] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!normalized) return []
  const lines = normalized.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => {
    if (line.includes('\t')) return line.split('\t')
    return [line]
  })
}

export function patchesFromPaste(
  grid: string[][],
  startRow: number,
  startCol: number,
  rowCount: number,
  colCount: number,
): { patches: CellPatch[]; rowCount: number; colCount: number } {
  let nextRows = rowCount
  let nextCols = colCount
  const patches: CellPatch[] = []
  for (let r = 0; r < grid.length; r++) {
    const row = startRow + r
    if (row >= MAX_ROW_COUNT) break
    if (row >= nextRows) nextRows = row + 1
    const cols = grid[r] ?? []
    for (let c = 0; c < cols.length; c++) {
      const col = startCol + c
      if (col >= MAX_COL_COUNT) break
      if (col >= nextCols) nextCols = col + 1
      patches.push({ row, col, value: sanitizeCellValue(cols[c]) })
    }
  }
  return { patches, rowCount: nextRows, colCount: nextCols }
}

export function isActiveSheetsUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && /active_sheet|ActiveSheet/i.test(err) && /does not exist/i.test(err)
  }
  const code = 'code' in err ? String((err as { code?: unknown }).code ?? '') : ''
  const message = 'message' in err ? String((err as { message?: unknown }).message ?? '') : String(err)
  if (code === 'P2021' || code === 'P2010' || code === '42P01') return true
  return /does not exist/i.test(message) && /active_sheet|ActiveSheetPermission|active_sheets/i.test(message)
}

export const SETUP_REQUIRED_MESSAGE =
  'ActiveSheets is not set up on this database yet. Apply prisma/migrations/20261230000000_active_sheets/migration.sql, then reload.'
