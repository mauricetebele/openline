/**
 * A small spreadsheet formula engine for Active Sheets.
 *
 * Cells whose raw text starts with "=" are formulas. Supports cell refs (A1),
 * ranges (A1:B3), + - * / ^ & and comparisons, parentheses, and common
 * functions (SUM, AVERAGE, MIN, MAX, COUNT, IF, ROUND, CONCAT, …). Everything is
 * evaluated client-side from the raw cell map, with memoization + circular-ref
 * detection. The stored cell value is always the raw formula; only the display
 * is computed.
 */

export type GetRaw = (row: number, col: number) => string

export function colToIndex(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}
export function indexToCol(index: number): string {
  let s = ''
  let n = index + 1
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26) }
  return s
}

const ERR = (code: string) => ({ __err: code })
const isErr = (v: unknown): v is { __err: string } => !!v && typeof v === 'object' && '__err' in (v as object)

type RangeVal = { __range: { r: number; c: number }[] }
type Value = number | string | boolean | { __err: string } | RangeVal

// ── Tokenizer ────────────────────────────────────────────────────────────────
type Tok = { t: string; v: string }
function tokenize(src: string): Tok[] {
  const toks: Tok[] = []
  let i = 0
  const s = src
  while (i < s.length) {
    const ch = s[i]
    if (ch === ' ' || ch === '\t' || ch === '\n') { i++; continue }
    if (ch === '"') {
      let j = i + 1, str = ''
      while (j < s.length && s[j] !== '"') { str += s[j]; j++ }
      toks.push({ t: 'str', v: str }); i = j + 1; continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(s[i + 1] ?? ''))) {
      let j = i, num = ''
      while (j < s.length && /[0-9.]/.test(s[j])) { num += s[j]; j++ }
      toks.push({ t: 'num', v: num }); i = j; continue
    }
    if (/[A-Za-z$]/.test(ch)) {
      let j = i, id = ''
      while (j < s.length && /[A-Za-z0-9$_.]/.test(s[j])) { id += s[j]; j++ }
      const m = id.replace(/\$/g, '').match(/^([A-Za-z]{1,3})([0-9]{1,7})$/)
      if (m) toks.push({ t: 'ref', v: m[1].toUpperCase() + m[2] })
      else toks.push({ t: 'id', v: id.toUpperCase() })
      i = j; continue
    }
    // operators
    const two = s.slice(i, i + 2)
    if (two === '<>' || two === '<=' || two === '>=') { toks.push({ t: 'op', v: two }); i += 2; continue }
    if ('+-*/^&=<>(),:%'.includes(ch)) { toks.push({ t: 'op', v: ch }); i++; continue }
    throw ERR('#ERROR!')
  }
  return toks
}

// ── Parser (recursive descent) ───────────────────────────────────────────────
type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'ref'; r: number; c: number }
  | { k: 'range'; r1: number; c1: number; r2: number; c2: number }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'neg'; a: Node }
  | { k: 'pct'; a: Node }
  | { k: 'call'; name: string; args: Node[] }
  | { k: 'bool'; v: boolean }

function refToRC(ref: string): { r: number; c: number } {
  const m = ref.match(/^([A-Z]+)([0-9]+)$/)!
  return { r: parseInt(m[2], 10) - 1, c: colToIndex(m[1]) }
}

function parse(toks: Tok[]): Node {
  let p = 0
  const peek = () => toks[p]
  const next = () => toks[p++]
  const expect = (v: string) => { const t = next(); if (!t || t.v !== v) throw ERR('#ERROR!') }

  function parsePrimary(): Node {
    const t = peek()
    if (!t) throw ERR('#ERROR!')
    if (t.t === 'num') { next(); return { k: 'num', v: parseFloat(t.v) } }
    if (t.t === 'str') { next(); return { k: 'str', v: t.v } }
    if (t.t === 'op' && t.v === '(') { next(); const e = parseExpr(); expect(')'); return e }
    if (t.t === 'op' && t.v === '-') { next(); return { k: 'neg', a: parseUnary() } }
    if (t.t === 'op' && t.v === '+') { next(); return parseUnary() }
    if (t.t === 'ref') {
      next()
      const a = refToRC(t.v)
      if (peek() && peek().t === 'op' && peek().v === ':') {
        next(); const t2 = next()
        if (!t2 || t2.t !== 'ref') throw ERR('#ERROR!')
        const b = refToRC(t2.v)
        return { k: 'range', r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) }
      }
      return { k: 'ref', r: a.r, c: a.c }
    }
    if (t.t === 'id') {
      next()
      if (t.v === 'TRUE') return { k: 'bool', v: true }
      if (t.v === 'FALSE') return { k: 'bool', v: false }
      if (peek() && peek().v === '(') {
        next()
        const args: Node[] = []
        if (peek() && peek().v !== ')') {
          args.push(parseExpr())
          while (peek() && peek().v === ',') { next(); args.push(parseExpr()) }
        }
        expect(')')
        return { k: 'call', name: t.v, args }
      }
      throw ERR('#NAME?')
    }
    throw ERR('#ERROR!')
  }
  function parsePostfix(): Node {
    let n = parsePrimary()
    while (peek() && peek().t === 'op' && peek().v === '%') { next(); n = { k: 'pct', a: n } }
    return n
  }
  function parseUnary(): Node {
    if (peek() && peek().t === 'op' && peek().v === '-') { next(); return { k: 'neg', a: parseUnary() } }
    if (peek() && peek().t === 'op' && peek().v === '+') { next(); return parseUnary() }
    return parsePostfix()
  }
  function parsePow(): Node {
    const a = parseUnary()
    if (peek() && peek().t === 'op' && peek().v === '^') { next(); return { k: 'bin', op: '^', a, b: parsePow() } }
    return a
  }
  function parseMul(): Node {
    let a = parsePow()
    while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) { const op = next().v; a = { k: 'bin', op, a, b: parsePow() } }
    return a
  }
  function parseAdd(): Node {
    let a = parseMul()
    while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) { const op = next().v; a = { k: 'bin', op, a, b: parseMul() } }
    return a
  }
  function parseConcat(): Node {
    let a = parseAdd()
    while (peek() && peek().t === 'op' && peek().v === '&') { next(); a = { k: 'bin', op: '&', a, b: parseAdd() } }
    return a
  }
  function parseExpr(): Node {
    let a = parseConcat()
    while (peek() && peek().t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) { const op = next().v; a = { k: 'bin', op, a, b: parseConcat() } }
    return a
  }
  const n = parseExpr()
  if (p !== toks.length) throw ERR('#ERROR!')
  return n
}

// ── Evaluation ───────────────────────────────────────────────────────────────
function toNum(v: Value): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v === '' || v == null) return 0
  if (typeof v === 'string') { const n = parseFloat(v); if (!isNaN(n) && /^-?\s*\d*\.?\d+(e-?\d+)?$/i.test(v.trim())) return n; throw ERR('#VALUE!') }
  if (isErr(v)) throw v
  throw ERR('#VALUE!')
}
function toStr(v: Value): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return fmtNum(v)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (isErr(v)) throw v
  return ''
}
function fmtNum(n: number): string {
  if (!isFinite(n)) return '#NUM!'
  return String(Math.round(n * 1e10) / 1e10)
}

interface Ctx {
  getRaw: GetRaw
  cache: Map<string, Value>
  stack: Set<string>
}

function resolveCell(r: number, c: number, ctx: Ctx): Value {
  if (r < 0 || c < 0) return ERR('#REF!')
  const key = `${r},${c}`
  if (ctx.cache.has(key)) return ctx.cache.get(key)!
  if (ctx.stack.has(key)) return ERR('#CIRC!')
  const raw = ctx.getRaw(r, c) ?? ''
  let val: Value
  if (raw.startsWith('=')) {
    ctx.stack.add(key)
    try { val = evalNode(parse(tokenize(raw.slice(1))), ctx) } catch (e) { val = isErr(e) ? e : ERR('#ERROR!') }
    ctx.stack.delete(key)
  } else if (raw.trim() === '') {
    val = ''
  } else {
    const n = parseFloat(raw)
    val = (!isNaN(n) && /^-?\s*\d*\.?\d+(e-?\d+)?$/i.test(raw.trim())) ? n : raw
  }
  ctx.cache.set(key, val)
  return val
}

function flattenArg(n: Node, ctx: Ctx): Value[] {
  if (n.k === 'range') {
    const out: Value[] = []
    for (let r = n.r1; r <= n.r2; r++) for (let c = n.c1; c <= n.c2; c++) out.push(resolveCell(r, c, ctx))
    return out
  }
  return [evalNode(n, ctx)]
}
function numericValues(args: Node[], ctx: Ctx): number[] {
  const out: number[] = []
  for (const a of args) for (const v of flattenArg(a, ctx)) {
    if (isErr(v)) throw v
    if (v === '' || v == null) continue
    if (typeof v === 'string') { const n = parseFloat(v); if (!isNaN(n) && /^-?\s*\d*\.?\d+/.test(v.trim())) out.push(n); continue }
    out.push(toNum(v))
  }
  return out
}

function callFn(name: string, args: Node[], ctx: Ctx): Value {
  const N = () => numericValues(args, ctx)
  const scalars = () => args.map(a => evalNode(a, ctx))
  switch (name) {
    case 'SUM': return N().reduce((s, x) => s + x, 0)
    case 'PRODUCT': return N().reduce((s, x) => s * x, 1)
    case 'AVERAGE': case 'AVG': { const n = N(); return n.length ? n.reduce((s, x) => s + x, 0) / n.length : ERR('#DIV/0!') }
    case 'MIN': { const n = N(); return n.length ? Math.min(...n) : 0 }
    case 'MAX': { const n = N(); return n.length ? Math.max(...n) : 0 }
    case 'COUNT': return N().length
    case 'COUNTA': { let k = 0; for (const a of args) for (const v of flattenArg(a, ctx)) if (v !== '' && v != null) k++; return k }
    case 'ROUND': { const [x, d] = N(); const p = Math.pow(10, d ?? 0); return Math.round(x * p) / p }
    case 'ROUNDUP': { const [x, d] = N(); const p = Math.pow(10, d ?? 0); return Math.ceil(x * p) / p }
    case 'ROUNDDOWN': { const [x, d] = N(); const p = Math.pow(10, d ?? 0); return Math.trunc(x * p) / p }
    case 'ABS': return Math.abs(N()[0] ?? 0)
    case 'INT': return Math.floor(N()[0] ?? 0)
    case 'SQRT': { const x = N()[0] ?? 0; return x < 0 ? ERR('#NUM!') : Math.sqrt(x) }
    case 'POWER': { const [x, y] = N(); return Math.pow(x, y) }
    case 'MOD': { const [x, y] = N(); return y === 0 ? ERR('#DIV/0!') : x - y * Math.floor(x / y) }
    case 'IF': { const c = evalNode(args[0], ctx); if (isErr(c)) return c; const t = toBool(c); return t ? (args[1] ? evalNode(args[1], ctx) : true) : (args[2] ? evalNode(args[2], ctx) : false) }
    case 'IFERROR': { try { const v = evalNode(args[0], ctx); return isErr(v) ? evalNode(args[1], ctx) : v } catch { return evalNode(args[1], ctx) } }
    case 'AND': { for (const v of scalars()) { if (isErr(v)) return v; if (!toBool(v)) return false } return true }
    case 'OR': { for (const v of scalars()) { if (isErr(v)) return v; if (toBool(v)) return true } return false }
    case 'NOT': return !toBool(evalNode(args[0], ctx))
    case 'CONCAT': case 'CONCATENATE': { let s = ''; for (const a of args) for (const v of flattenArg(a, ctx)) s += toStr(v); return s }
    case 'LEN': return toStr(evalNode(args[0], ctx)).length
    case 'LEFT': { const s = toStr(evalNode(args[0], ctx)); const n = args[1] ? toNum(evalNode(args[1], ctx)) : 1; return s.slice(0, n) }
    case 'RIGHT': { const s = toStr(evalNode(args[0], ctx)); const n = args[1] ? toNum(evalNode(args[1], ctx)) : 1; return s.slice(s.length - n) }
    case 'MID': { const s = toStr(evalNode(args[0], ctx)); const start = toNum(evalNode(args[1], ctx)); const len = toNum(evalNode(args[2], ctx)); return s.slice(start - 1, start - 1 + len) }
    case 'UPPER': return toStr(evalNode(args[0], ctx)).toUpperCase()
    case 'LOWER': return toStr(evalNode(args[0], ctx)).toLowerCase()
    case 'TRIM': return toStr(evalNode(args[0], ctx)).trim()
    default: return ERR('#NAME?')
  }
}
function toBool(v: Value): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') return v.toUpperCase() === 'TRUE' || (v !== '' && !isNaN(parseFloat(v)) && parseFloat(v) !== 0)
  return false
}

function evalNode(n: Node, ctx: Ctx): Value {
  switch (n.k) {
    case 'num': return n.v
    case 'str': return n.v
    case 'bool': return n.v
    case 'ref': return resolveCell(n.r, n.c, ctx)
    case 'range': { const v = resolveCell(n.r1, n.c1, ctx); return v } // scalar context → top-left
    case 'neg': { const v = evalNode(n.a, ctx); if (isErr(v)) return v; return -toNum(v) }
    case 'pct': { const v = evalNode(n.a, ctx); if (isErr(v)) return v; return toNum(v) / 100 }
    case 'call': return callFn(n.name, n.args, ctx)
    case 'bin': {
      const a = evalNode(n.a, ctx); if (isErr(a)) return a
      const b = evalNode(n.b, ctx); if (isErr(b)) return b
      try {
        switch (n.op) {
          case '+': return toNum(a) + toNum(b)
          case '-': return toNum(a) - toNum(b)
          case '*': return toNum(a) * toNum(b)
          case '/': { const d = toNum(b); return d === 0 ? ERR('#DIV/0!') : toNum(a) / d }
          case '^': return Math.pow(toNum(a), toNum(b))
          case '&': return toStr(a) + toStr(b)
          case '=': return cmp(a, b) === 0
          case '<>': return cmp(a, b) !== 0
          case '<': return cmp(a, b) < 0
          case '>': return cmp(a, b) > 0
          case '<=': return cmp(a, b) <= 0
          case '>=': return cmp(a, b) >= 0
        }
      } catch (e) { return isErr(e) ? e : ERR('#VALUE!') }
      return ERR('#ERROR!')
    }
  }
}
function cmp(a: Value, b: Value): number {
  const an = typeof a === 'number', bn = typeof b === 'number'
  if (an && bn) return (a as number) - (b as number)
  const as = toStr(a), bs = toStr(b)
  return as < bs ? -1 : as > bs ? 1 : 0
}

/** Evaluate one cell's raw text to its display string. */
export function evaluateCell(raw: string, getRaw: GetRaw, startKey?: string): string {
  if (!raw.startsWith('=')) return raw
  const ctx: Ctx = { getRaw, cache: new Map(), stack: new Set(startKey ? [startKey] : []) }
  try {
    const v = evalNode(parse(tokenize(raw.slice(1))), ctx)
    if (isErr(v)) return v.__err
    return toStr(v)
  } catch (e) {
    return isErr(e) ? e.__err : '#ERROR!'
  }
}

/** Build a display map for the whole grid (shared cache for speed). */
export function buildDisplayMap(getRaw: GetRaw, rows: number, cols: number): Map<string, string> {
  const map = new Map<string, string>()
  const ctx: Ctx = { getRaw, cache: new Map(), stack: new Set() }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const raw = getRaw(r, c) ?? ''
    if (!raw.startsWith('=')) { if (raw) map.set(`${r},${c}`, raw); continue }
    const v = resolveCell(r, c, ctx)
    map.set(`${r},${c}`, isErr(v) ? v.__err : toStr(v))
  }
  return map
}
