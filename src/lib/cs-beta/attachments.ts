import { put } from '@vercel/blob'

export interface CsBetaAttachment {
  url: string | null
  filename: string
  contentType: string
  size: number
}

const MAX_SIZE = 4 * 1024 * 1024
const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv',
])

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
