import { mkdir, readFile, writeFile } from 'fs/promises'
import path from 'path'
import { put } from '@vercel/blob'

export interface CsBetaAttachment {
  url: string | null
  filename: string
  contentType: string
  size: number
}

export interface CsBetaOutboundFileBytes {
  filename: string
  contentType: string
  contentBase64: string
  size: number
}

const MAX_SIZE = 4 * 1024 * 1024
const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv',
])

/** Gmail + Amazon Buyer-Seller Messaging: keep the whole reply under 10 MB. */
export const CS_BETA_OUTBOUND_MAX_TOTAL_BYTES = 10 * 1024 * 1024
export const CS_BETA_OUTBOUND_MAX_FILES = 10

const EXT_TO_TYPE: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  txt: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

const OUTBOUND_ALLOWED_TYPES = new Set(Object.values(EXT_TO_TYPE))
const LOCAL_DIR = path.join(process.cwd(), '.data', 'cs-beta-attachments')
const LOCAL_URL_PREFIX = '/api/cs-beta/files/'

export function sanitizeAttachmentFilename(filename: string): string {
  const base = filename.replace(/\\/g, '/').split('/').pop() || 'attachment'
  return base.replace(/[\r\n"]/g, '').slice(0, 200) || 'attachment'
}

export function normalizeOutboundContentType(filename: string, contentType?: string | null): string {
  const raw = (contentType || '').trim().toLowerCase()
  if (raw === 'image/jpg') return 'image/jpeg'
  if (OUTBOUND_ALLOWED_TYPES.has(raw)) return raw
  const ext = sanitizeAttachmentFilename(filename).split('.').pop()?.toLowerCase() || ''
  return EXT_TO_TYPE[ext] || raw || 'application/octet-stream'
}

export function outboundTotalBytes(attachments: { size: number }[]): number {
  return attachments.reduce((sum, a) => sum + (typeof a.size === 'number' ? a.size : 0), 0)
}

export function validateOutboundAttachments(
  incoming: { filename: string; contentType: string; size: number }[],
  existing: { size: number }[] = [],
): { ok: true } | { ok: false; error: string } {
  if (incoming.length === 0) return { ok: false, error: 'No file provided.' }
  if (existing.length + incoming.length > CS_BETA_OUTBOUND_MAX_FILES) {
    return { ok: false, error: `You can attach up to ${CS_BETA_OUTBOUND_MAX_FILES} files.` }
  }

  for (const file of incoming) {
    const filename = sanitizeAttachmentFilename(file.filename)
    const contentType = normalizeOutboundContentType(filename, file.contentType)
    if (!filename || file.size <= 0) {
      return { ok: false, error: `${filename || 'File'} is empty.` }
    }
    if (!OUTBOUND_ALLOWED_TYPES.has(contentType)) {
      return {
        ok: false,
        error: `${filename} is not an allowed type. Use PDF, PNG, JPG, GIF, TXT, or DOCX.`,
      }
    }
    if (file.size > CS_BETA_OUTBOUND_MAX_TOTAL_BYTES) {
      return { ok: false, error: `${filename} exceeds the 10 MB attachment limit.` }
    }
  }

  const total = outboundTotalBytes(existing) + incoming.reduce((sum, f) => sum + f.size, 0)
  if (total > CS_BETA_OUTBOUND_MAX_TOTAL_BYTES) {
    return { ok: false, error: 'Attachments exceed the 10 MB total limit for Gmail and Amazon buyer messages.' }
  }
  return { ok: true }
}

function blobConfigured(): boolean {
  return !!process.env.BLOB_READ_WRITE_TOKEN
}

function localFilePath(storedName: string): string {
  return path.join(LOCAL_DIR, storedName)
}

export function localCsBetaFileUrl(storedName: string): string {
  return `${LOCAL_URL_PREFIX}${encodeURIComponent(storedName)}`
}

export function storedNameFromLocalUrl(url: string): string | null {
  if (!url.startsWith(LOCAL_URL_PREFIX)) return null
  const name = decodeURIComponent(url.slice(LOCAL_URL_PREFIX.length))
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return null
  return name
}

export async function readLocalCsBetaFile(storedName: string): Promise<Buffer | null> {
  try {
    return await readFile(localFilePath(storedName))
  } catch {
    return null
  }
}

export async function storeOutboundCsBetaFile(file: {
  filename: string
  contentType: string
  buffer: Buffer
}): Promise<CsBetaAttachment> {
  const filename = sanitizeAttachmentFilename(file.filename)
  const contentType = normalizeOutboundContentType(filename, file.contentType)
  const storedName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${filename.replace(/[^A-Za-z0-9._-]/g, '_')}`

  if (blobConfigured()) {
    const blob = await put(`cs-beta/outbound/${storedName}`, file.buffer, {
      access: 'public',
      contentType,
    })
    return { url: blob.url, filename, contentType, size: file.buffer.length }
  }

  await mkdir(LOCAL_DIR, { recursive: true })
  await writeFile(localFilePath(storedName), file.buffer)
  return { url: localCsBetaFileUrl(storedName), filename, contentType, size: file.buffer.length }
}

export async function loadOutboundAttachmentBytes(att: CsBetaAttachment): Promise<CsBetaOutboundFileBytes> {
  if (!att.url) {
    throw new Error(`Attachment ${att.filename} was not stored and cannot be sent.`)
  }

  let buffer: Buffer
  const localName = storedNameFromLocalUrl(att.url)
  if (localName) {
    const local = await readLocalCsBetaFile(localName)
    if (!local) throw new Error(`Attachment ${att.filename} is missing from storage.`)
    buffer = local
  } else if (/^https?:\/\//i.test(att.url)) {
    const res = await fetch(att.url)
    if (!res.ok) throw new Error(`Could not download attachment ${att.filename} (${res.status}).`)
    buffer = Buffer.from(await res.arrayBuffer())
  } else {
    throw new Error(`Attachment ${att.filename} has an unsupported storage URL.`)
  }

  if (buffer.length === 0) throw new Error(`Attachment ${att.filename} is empty.`)
  return {
    filename: sanitizeAttachmentFilename(att.filename),
    contentType: att.contentType || 'application/octet-stream',
    contentBase64: buffer.toString('base64'),
    size: buffer.length,
  }
}

export async function storeCsBetaAttachments(
  raw: unknown,
): Promise<CsBetaAttachment[]> {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const out: CsBetaAttachment[] = []

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as {
      url?: string
      filename?: string
      contentType?: string
      size?: number
      contentBase64?: string
    }
    const filename = (a.filename || 'attachment').slice(0, 200)
    const contentType = a.contentType || 'application/octet-stream'
    const size = typeof a.size === 'number' ? a.size : 0

    if (a.url && /^https?:\/\//i.test(a.url)) {
      out.push({ url: a.url, filename, contentType, size })
      continue
    }

    if (!a.contentBase64) {
      out.push({ url: null, filename, contentType, size })
      continue
    }

    const b64 = a.contentBase64.includes(',') ? a.contentBase64.split(',').pop()! : a.contentBase64
    const buf = Buffer.from(b64, 'base64')
    if (buf.length === 0 || buf.length > MAX_SIZE) {
      out.push({ url: null, filename, contentType, size: buf.length })
      continue
    }
    if (!ALLOWED_TYPES.has(contentType) && !contentType.startsWith('image/')) {
      out.push({ url: null, filename, contentType, size: buf.length })
      continue
    }

    try {
      const blob = await put(`cs-beta/${Date.now()}-${filename}`, buf, {
        access: 'public',
        contentType,
      })
      out.push({ url: blob.url, filename, contentType, size: buf.length })
    } catch (err) {
      console.error('[cs-beta] blob upload failed:', err)
      out.push({ url: null, filename, contentType, size: buf.length })
    }
  }

  return out
}
