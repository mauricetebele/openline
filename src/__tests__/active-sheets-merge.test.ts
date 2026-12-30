import {
  applyCellPatches,
  mergeRemoteCells,
  parseClipboardGrid,
  parseCellPatches,
  patchesFromPaste,
  cellKey,
} from '@/lib/active-sheets'

describe('ActiveSheets save/merge', () => {
  it('keeps concurrent edits on different cells', () => {
    const first = applyCellPatches([], [{ row: 1, col: 0, value: 'SN-AAA' }], {
      now: 1, userId: 'alice', startVersion: 1,
    })
    const second = applyCellPatches(first.cells, [{ row: 2, col: 0, value: 'SN-BBB' }], {
      now: 2, userId: 'bob', startVersion: first.nextVersion,
    })
    const values = Object.fromEntries(second.cells.map((c) => [cellKey(c.row, c.col), c.value]))
    expect(values['1:0']).toBe('SN-AAA')
    expect(values['2:0']).toBe('SN-BBB')
  })

  it('does not replace the whole grid when one cell is saved', () => {
    const existing = [
      { row: 0, col: 0, value: 'Serial', version: 2, updatedAt: 1, updatedById: 'alice' },
      { row: 1, col: 0, value: 'KEEP-ME', version: 3, updatedAt: 1, updatedById: 'alice' },
    ]
    const saved = applyCellPatches(existing, [{ row: 1, col: 1, value: 'note' }], {
      now: 2, userId: 'bob', startVersion: 3,
    })
    expect(saved.cells.find((c) => c.row === 1 && c.col === 0)?.value).toBe('KEEP-ME')
    expect(saved.cells.find((c) => c.row === 1 && c.col === 1)?.value).toBe('note')
  })

  it('clears a cell when the saved value is empty', () => {
    const existing = [
      { row: 1, col: 0, value: 'SN-OLD', version: 2, updatedAt: 1, updatedById: 'alice' },
    ]
    const saved = applyCellPatches(existing, [{ row: 1, col: 0, value: '' }], {
      now: 2, userId: 'alice', startVersion: 2,
    })
    expect(saved.cells).toHaveLength(0)
    expect(saved.deleted).toEqual([{ row: 1, col: 0 }])
  })

  it('does not overwrite a pending local edit when remote cells arrive', () => {
    const merged = mergeRemoteCells(
      { '1:0': 'LOCAL', '2:0': 'OLD' },
      [{ row: 1, col: 0, value: 'REMOTE' }, { row: 2, col: 0, value: 'NEW' }],
      { pendingKeys: ['1:0'] },
    )
    expect(merged['1:0']).toBe('LOCAL')
    expect(merged['2:0']).toBe('NEW')
  })

  it('rejects patches outside the current grid', () => {
    const parsed = parseCellPatches([{ row: 99, col: 0, value: 'x' }], 40, 8)
    expect(parsed.ok).toBe(false)
  })
})

describe('ActiveSheets paste and scanner entry', () => {
  it('parses a pasted column of serials from Excel or a scanner dump', () => {
    expect(parseClipboardGrid('SN1\nSN2\nSN3\n')).toEqual([['SN1'], ['SN2'], ['SN3']])
    expect(parseClipboardGrid('A1\tB1\nA2\tB2')).toEqual([['A1', 'B1'], ['A2', 'B2']])
  })

  it('expands the grid when a paste runs past the last row', () => {
    const pasted = patchesFromPaste([['S1'], ['S2'], ['S3']], 39, 0, 40, 8)
    expect(pasted.rowCount).toBe(42)
    expect(pasted.patches.map((p) => p.value)).toEqual(['S1', 'S2', 'S3'])
    expect(pasted.patches[2]).toEqual({ row: 41, col: 0, value: 'S3' })
  })
})
