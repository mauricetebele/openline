/**
 * Derive brand / model / storage / color / carrier / grade / UPC from an
 * internal product. The Product table stores sku + description only; attributes
 * are encoded in those two strings (see description-guesser SKU layout).
 */
import { parseProductAttrs } from '@/lib/product-attributes'
import type { InternalProductAttrs } from './types'

const FAMILY_BRAND: Record<string, { brand: string; line: string | null }> = {
  IPHONE: { brand: 'Apple', line: 'iPhone' },
  IPAD: { brand: 'Apple', line: 'iPad' },
  IWATCH: { brand: 'Apple', line: 'Apple Watch' },
  WATCH: { brand: 'Apple', line: 'Apple Watch' },
  AIRPODS: { brand: 'Apple', line: 'AirPods' },
  MACBOOK: { brand: 'Apple', line: 'MacBook' },
  MBA: { brand: 'Apple', line: 'MacBook Air' },
  MBP: { brand: 'Apple', line: 'MacBook Pro' },
  IMAC: { brand: 'Apple', line: 'iMac' },
  IMAC27: { brand: 'Apple', line: 'iMac 27"' },
  MACMINI: { brand: 'Apple', line: 'Mac mini' },
  PIXEL: { brand: 'Google', line: 'Pixel' },
  SAM: { brand: 'Samsung', line: 'Galaxy' },
  GALAXY: { brand: 'Samsung', line: 'Galaxy' },
  MOTO: { brand: 'Motorola', line: 'Moto' },
  SURFACE: { brand: 'Microsoft', line: 'Surface' },
}

const DESCRIPTION_BRANDS = [
  'Apple', 'Samsung', 'Google', 'Motorola', 'OnePlus', 'Sony', 'LG',
  'Microsoft', 'Dell', 'HP', 'Lenovo', 'Amazon', 'Nokia', 'TCL', 'Asus',
]

const CARRIER_TOKENS: Record<string, string> = {
  UNLK: 'Unlocked',
  UNLOCKED: 'Unlocked',
  UNL: 'Unlocked',
  ATT: 'AT&T',
  AT_T: 'AT&T',
  VZW: 'Verizon',
  VERIZON: 'Verizon',
  TMO: 'T-Mobile',
  TMOBILE: 'T-Mobile',
  TMOB: 'T-Mobile',
  SPR: 'Sprint',
  SPRINT: 'Sprint',
  WIFI: 'Wi-Fi',
  WF: 'Wi-Fi',
  GSM: 'GSM',
  Cricket: 'Cricket',
  CRICKET: 'Cricket',
}

const GRADE_TOKENS: Record<string, string> = {
  RW: 'Renewed',
  RENEWED: 'Renewed',
  NIB: 'New in Box',
  NEW: 'New',
  OB: 'Open Box',
  A: 'Grade A',
  B: 'Grade B',
  C: 'Grade C',
  D: 'Grade D',
}

const MODEL_WORD: Record<string, string> = {
  PROMAX: 'Pro Max',
  PRO: 'Pro',
  MAX: 'Max',
  PLUS: 'Plus',
  MINI: 'Mini',
  ULTRA: 'Ultra',
  AIR: 'Air',
  SE: 'SE',
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
}

/** Expand a compact SKU model token: 13PROMAX → 13 Pro Max. */
export function expandModelToken(token: string): string {
  const t = token.trim().toUpperCase()
  if (!t) return ''
  const m = t.match(/^(\d+)(PROMAX|PRO|MAX|PLUS|MINI|ULTRA|AIR|SE)?$/)
  if (m) {
    const suffix = m[2] ? ` ${MODEL_WORD[m[2]] ?? titleCase(m[2])}` : ''
    return `${m[1]}${suffix}`
  }
  return t.replace(/([A-Z]+)(\d)/g, '$1 $2').replace(/(\d)([A-Z]+)/g, '$1 $2')
}

function detectBrandFromDescription(description: string): string | null {
  const trimmed = description.trim()
  for (const b of DESCRIPTION_BRANDS) {
    if (new RegExp(`^${b}\\b`, 'i').test(trimmed) || new RegExp(`\\b${b}\\b`, 'i').test(trimmed)) return b
  }
  if (/\biPhone\b|\biPad\b|\bMacBook\b|\bAirPods\b|\biMac\b/i.test(trimmed)) return 'Apple'
  if (/\bGalaxy\b/i.test(trimmed)) return 'Samsung'
  if (/\bPixel\b/i.test(trimmed)) return 'Google'
  return null
}

function detectCarrierFromText(text: string): string | null {
  if (/\bunlocked\b/i.test(text)) return 'Unlocked'
  if (/\bAT\s*&\s*T\b|\bATT\b/i.test(text)) return 'AT&T'
  if (/\bVerizon\b|\bVZW\b/i.test(text)) return 'Verizon'
  if (/\bT[-\s]?Mobile\b|\bTMO\b/i.test(text)) return 'T-Mobile'
  if (/\bSprint\b/i.test(text)) return 'Sprint'
  if (/\bWi-?Fi\b/i.test(text)) return 'Wi-Fi'
  if (/\bCricket\b/i.test(text)) return 'Cricket'
  return null
}

function detectUpc(text: string): string | null {
  const labeled = text.match(/\b(?:UPC|EAN|GTIN)[:\s-]*(\d{8}|\d{12,14})\b/i)
  if (labeled) return labeled[1]
  const bare = text.match(/\b(\d{12,14})\b/)
  return bare ? bare[1] : null
}

function storageFromSkuToken(token: string): string | null {
  if (/^\d+TB$/i.test(token)) return token.toUpperCase()
  if (/^\d+GB$/i.test(token)) return token.toUpperCase()
  if (/^\d+$/.test(token)) {
    const n = Number(token)
    if ([32, 64, 128, 256, 512, 1024, 2048].includes(n)) return n >= 1024 ? `${n / 1024}TB` : `${n}GB`
  }
  return null
}

function extractModelFromDescription(description: string, brand: string | null): string | null {
  let s = description
    .replace(/\[[^\]]*]/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s?(?:GB|TB)\b/gi, ' ')
    .replace(/\b(?:Unlocked|AT&T|Verizon|T-Mobile|Sprint|Wi-?Fi|GSM|Cricket)\b/gi, ' ')
    .replace(/\b(?:Renewed|Grade\s*[A-D]|New in Box|Open Box)\b/gi, ' ')
  if (brand) s = s.replace(new RegExp(`\\b${brand}\\b`, 'ig'), ' ')
  const color = parseProductAttrs(description).color
  if (color) s = s.replace(new RegExp(`\\b${color.replace(/ /g, '\\s+')}\\b`, 'ig'), ' ')
  const model = s.replace(/[^A-Za-z0-9+"\s-]/g, ' ').replace(/\s+/g, ' ').trim()
  return model || null
}

export function extractProductAttributes(product: {
  id: string
  sku: string
  description: string
}): InternalProductAttrs {
  const sku = product.sku.trim()
  const description = product.description.trim()
  const tokens = sku.toUpperCase().split('-').filter(Boolean)
  const family = tokens[0] ?? ''
  const familyInfo = FAMILY_BRAND[family] ?? null

  const parsed = parseProductAttrs(`${description} ${sku.replace(/-/g, ' ')}`)
  const brand = detectBrandFromDescription(description) ?? familyInfo?.brand ?? null

  let storage = parsed.storage
  let color = parsed.color
  let carrier = detectCarrierFromText(description)
  let grade: string | null = GRADE_TOKENS[tokens[tokens.length - 1] ?? ''] ?? null
  if (!grade) {
    const g = description.match(/\bGrade\s*([A-D])\b/i)
    if (g) grade = `Grade ${g[1].toUpperCase()}`
    else if (/\bRenewed\b/i.test(description) || /\bRW\b/.test(sku.toUpperCase())) grade = 'Renewed'
  }

  for (const tok of tokens.slice(1)) {
    if (!storage) storage = storageFromSkuToken(tok)
    if (!carrier && CARRIER_TOKENS[tok]) carrier = CARRIER_TOKENS[tok]
    if (!color && /^[A-Z]+$/.test(tok) && !CARRIER_TOKENS[tok] && !GRADE_TOKENS[tok] && tok.length > 2) {
      color = titleCase(tok)
    }
  }

  let model = extractModelFromDescription(description, brand)
  if (!model && familyInfo?.line && tokens[1]) {
    model = `${familyInfo.line} ${expandModelToken(tokens[1])}`.trim()
  } else if (!model && tokens[1]) {
    model = expandModelToken(tokens[1])
  }

  return {
    productId: product.id,
    sku,
    description,
    brand,
    model,
    storage,
    ram: parsed.ram,
    color,
    carrier,
    grade,
    upc: detectUpc(`${sku} ${description}`),
  }
}
