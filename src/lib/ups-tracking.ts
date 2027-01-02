/**
 * Carrier tracking — UPS API v2 (OAuth 2.0) + link fallbacks for all carriers.
 *
 * Credentials are loaded from the database (ups_credentials table) first,
 * with a fallback to environment variables UPS_CLIENT_ID / UPS_CLIENT_SECRET.
 *
 * Register for free at: https://developer.ups.com
 */
import axios from 'axios'
import { prisma } from '@/lib/prisma'
import { decrypt } from '@/lib/crypto'
import { PDFDocument, degrees } from 'pdf-lib'

const UPS_AUTH_URL   = 'https://onlinetools.ups.com/security/v1/oauth/token'
const UPS_TRACK_URL  = 'https://onlinetools.ups.com/api/track/v1/details'
const UPS_SHIP_URL   = 'https://onlinetools.ups.com/api/shipments/v1/ship'
const UPS_RATE_URL   = 'https://onlinetools.ups.com/api/rating/v1/Rate'
const UPS_SHOP_URL   = 'https://onlinetools.ups.com/api/rating/v1/Shop'

const FEDEX_AUTH_URL  = 'https://apis.fedex.com/oauth/token'
const FEDEX_TRACK_URL = 'https://apis.fedex.com/track/v1/trackingnumbers'

// Per-credential token cache (keyed by credential ID or '_env' for env fallback)
const tokenCache = new Map<string, { token: string; expiresAt: number }>()
let cachedFedexToken: { token: string; expiresAt: number } | null = null

interface UPSCreds { id: string; clientId: string; clientSecret: string; accountNumber: string | null }

async function getUPSCredentials(): Promise<UPSCreds> {
  // Try DB first — load the default account
  try {
    const cred = await prisma.upsCredential.findFirst({
      where: { isActive: true, isDefault: true },
    })
    if (cred) {
      return {
        id:            cred.id,
        clientId:      decrypt(cred.clientIdEnc),
        clientSecret:  decrypt(cred.clientSecretEnc),
        accountNumber: cred.accountNumberEnc ? decrypt(cred.accountNumberEnc) : null,
      }
    }
    // Fallback: any active account if none marked default
    const any = await prisma.upsCredential.findFirst({ where: { isActive: true } })
    if (any) {
      return {
        id:            any.id,
        clientId:      decrypt(any.clientIdEnc),
        clientSecret:  decrypt(any.clientSecretEnc),
        accountNumber: any.accountNumberEnc ? decrypt(any.accountNumberEnc) : null,
      }
    }
  } catch { /* fall through to env */ }

  // Fallback to environment variables
  const clientId     = process.env.UPS_CLIENT_ID
  const clientSecret = process.env.UPS_CLIENT_SECRET
  if (clientId && clientSecret) {
    return { id: '_env', clientId, clientSecret, accountNumber: process.env.UPS_ACCOUNT_NUMBER ?? null }
  }

  throw new Error('UPS API credentials are not configured. Add them in Settings → UPS API.')
}

async function getUPSCredentialsById(credentialId: string): Promise<UPSCreds> {
  const cred = await prisma.upsCredential.findFirst({
    where: { id: credentialId, isActive: true },
  })
  if (!cred) throw new Error('UPS account not found or deactivated.')
  return {
    id:            cred.id,
    clientId:      decrypt(cred.clientIdEnc),
    clientSecret:  decrypt(cred.clientSecretEnc),
    accountNumber: cred.accountNumberEnc ? decrypt(cred.accountNumberEnc) : null,
  }
}

/**
 * Resolve which UPS account a 1Z label was created under, by matching the 6-char
 * shipper account number embedded in the tracking number (chars 3–8 of a 1Z
 * number) against each active account's decrypted account number.
 *
 * A UPS void MUST use the same account that created the shipment — otherwise UPS
 * returns 190102 "No Shipment found within the allowed void period" even when the
 * shipment is perfectly voidable. Returns the credential id, or null if there's
 * no confident match (caller should then fall back to a stored id / the default).
 */
export async function resolveUpsCredentialByTracking(trackingNumber: string | null | undefined): Promise<string | null> {
  const t = (trackingNumber ?? '').toUpperCase().replace(/\s+/g, '')
  if (!t.startsWith('1Z') || t.length < 8) return null
  const shipperAccount = t.slice(2, 8)
  const creds = await prisma.upsCredential.findMany({ where: { isActive: true } })
  for (const c of creds) {
    if (!c.accountNumberEnc) continue
    try {
      if (decrypt(c.accountNumberEnc).toUpperCase() === shipperAccount) return c.id
    } catch { /* skip accounts whose secret can't be decrypted */ }
  }
  return null
}

async function getUPSToken(creds?: UPSCreds): Promise<string> {
  const resolved = creds ?? await getUPSCredentials()
  const { id, clientId, clientSecret } = resolved

  if (!clientId || !clientSecret) {
    throw new Error('UPS API credentials are not configured. Add them in Settings → UPS API.')
  }

  const cached = tokenCache.get(id)
  if (cached && Date.now() < cached.expiresAt - 30_000) {
    return cached.token
  }

  tokenCache.delete(id)

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const { data } = await axios.post<{ access_token: string; expires_in: number }>(
    UPS_AUTH_URL,
    'grant_type=client_credentials',
    { headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' } },
  )

  tokenCache.set(id, { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1_000 })
  return data.access_token
}

// ─── FedEx Credentials & Token ────────────────────────────────────────────────

async function getFedExCredentials(): Promise<{ clientId: string; clientSecret: string; accountNumber: string | null }> {
  try {
    const cred = await prisma.fedexCredential.findFirst({ where: { isActive: true } })
    if (cred) {
      return {
        clientId:      decrypt(cred.clientIdEnc),
        clientSecret:  decrypt(cred.clientSecretEnc),
        accountNumber: cred.accountNumberEnc ? decrypt(cred.accountNumberEnc) : null,
      }
    }
  } catch { /* fall through */ }

  throw new Error('FedEx API credentials are not configured. Add them in Settings → FedEx API.')
}

async function getFedExToken(): Promise<string> {
  const { clientId, clientSecret } = await getFedExCredentials()

  if (cachedFedexToken && Date.now() < cachedFedexToken.expiresAt - 30_000) {
    return cachedFedexToken.token
  }

  cachedFedexToken = null

  const { data } = await axios.post<{ access_token: string; expires_in: number }>(
    FEDEX_AUTH_URL,
    new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
  )

  cachedFedexToken = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1_000 }
  return cachedFedexToken.token
}

export type Carrier = 'UPS' | 'USPS' | 'FEDEX' | 'AMZL' | 'UNKNOWN'

/** Detect likely carrier from tracking number format */
export function detectCarrier(tracking: string): Carrier {
  const t = tracking.trim().toUpperCase()

  // Amazon Logistics (TBA + digits)
  if (/^TBA\d{12,}$/.test(t)) return 'AMZL'

  // UPS: 1Z + 16 alphanumeric chars, or 9/18 digit numeric
  if (t.startsWith('1Z') && t.length === 18) return 'UPS'
  if (/^\d{9}$/.test(t) || /^\d{18}$/.test(t)) return 'UPS'

  // USPS: 9xxxx (22 digit) or 9xxxxx various long formats
  if (/^9[2-5]\d{18,}$/.test(t) || /^[0-9]{20,22}$/.test(t)) return 'USPS'

  // FedEx: 12, 15 or 20 digit
  if (/^\d{12}$/.test(t) || /^\d{15}$/.test(t)) return 'FEDEX'

  return 'UNKNOWN'
}

export function trackingUrl(tracking: string): string {
  const carrier = detectCarrier(tracking)
  if (carrier === 'UPS')   return `https://www.ups.com/track?tracknum=${tracking}`
  if (carrier === 'USPS')  return `https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1=${tracking}`
  if (carrier === 'FEDEX') return `https://www.fedex.com/fedextrack/?trknbr=${tracking}`
  if (carrier === 'AMZL')  return `https://www.amazon.com/progress-tracker/package/ref=ppx_yo_dt_b_track_package?_encoding=UTF8&itemId=&orderId=${tracking}`
  return `https://www.google.com/search?q=${encodeURIComponent(tracking + ' tracking')}`
}

// ─── Rich tracking result ─────────────────────────────────────────────────────

export interface TrackingResult {
  status:            string
  deliveredAt:       Date | null  // set when package is delivered
  estimatedDelivery: Date | null  // set when package is in transit
  shippedAt:         Date | null  // first real carrier scan (tender to carrier), null until scanned
}

/**
 * True for a UPS activity that is a pre-tender "label created / ready for UPS"
 * event — the shipper made a label but UPS has not yet taken possession. These
 * must NOT count as the ship/tender date.
 */
function isPreTenderActivity(a: { status?: { type?: string; code?: string; description?: string } }): boolean {
  const type = a.status?.type ?? ''
  const code = a.status?.code ?? ''
  const desc = (a.status?.description ?? '').toLowerCase()
  if (type === 'M' || code === 'MP') return true // Manifest / label created
  return /label created|ready for ups|order processed|shipment ready|billing information received|has not (yet )?received|not yet received/.test(desc)
}

// UPS date format is YYYYMMDD, time is HHMMSS (local time, no timezone)
function parseUpsDate(yyyymmdd: string | undefined, hhmmss?: string): Date | null {
  if (!yyyymmdd || yyyymmdd.length < 8) return null
  const y = parseInt(yyyymmdd.slice(0, 4), 10)
  const m = parseInt(yyyymmdd.slice(4, 6), 10) - 1
  const d = parseInt(yyyymmdd.slice(6, 8), 10)
  if (hhmmss && hhmmss.length >= 6) {
    const h  = parseInt(hhmmss.slice(0, 2), 10)
    const mi = parseInt(hhmmss.slice(2, 4), 10)
    const s  = parseInt(hhmmss.slice(4, 6), 10)
    return new Date(y, m, d, h, mi, s)
  }
  return new Date(y, m, d)
}

/**
 * Fetch live carrier status for a UPS tracking number.
 * Returns a rich TrackingResult with actual delivery date or estimated delivery.
 * Throws a descriptive Error on any failure.
 */
export async function getCarrierStatus(tracking: string): Promise<TrackingResult> {
  const carrier = detectCarrier(tracking)

  if (carrier === 'AMZL') {
    throw new Error('Amazon Logistics (AMZL) tracking is not available via API. Use the Track link to check on Amazon.com.')
  }
  if (carrier === 'USPS') {
    throw new Error('USPS tracking status requires a USPS Web Tools account. Use the Track link to check on USPS.com.')
  }
  if (carrier === 'FEDEX') {
    return getFedExTrackingStatus(tracking)
  }
  if (carrier === 'UNKNOWN') {
    throw new Error(`Carrier could not be detected for tracking number "${tracking}". Use the Track link to look it up manually.`)
  }

  // UPS — retry on 429 with exponential backoff
  const token = await getUPSToken()

  let data: unknown
  const MAX_RETRIES = 4
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await axios.get(
        `${UPS_TRACK_URL}/${encodeURIComponent(tracking)}`,
        {
          params: { locale: 'en_US', returnSignature: 'false' },
          headers: {
            Authorization: `Bearer ${token}`,
            transId: `refund-auditor-${Date.now()}`,
            transactionSrc: 'RefundAuditor',
          },
        },
      )
      data = res.data
      break
    } catch (e: unknown) {
      const axiosErr = e as { response?: { status?: number; data?: { response?: { errors?: { message?: string }[] } } } }
      if (axiosErr?.response?.status === 429 && attempt < MAX_RETRIES) {
        const wait = Math.pow(2, attempt) * 1000 + Math.random() * 500
        console.log('[UPS Track] 429 rate limited — retrying in %dms (attempt %d/%d)', Math.round(wait), attempt + 1, MAX_RETRIES)
        await new Promise(r => setTimeout(r, wait))
        continue
      }
      const msg = axiosErr?.response?.data?.response?.errors?.[0]?.message
      throw new Error(msg ?? 'UPS API request failed. Check your credentials and try again.')
    }
  }

  interface UpsDeliveryDate { type?: string; date?: string }
  interface UpsDeliveryTime { type?: string; startTime?: string; endTime?: string }
  interface UpsActivity {
    status?: { type?: string; code?: string; description?: string }
    date?: string
    time?: string
  }
  interface UpsPkg {
    currentStatus?: { code?: string; simplifiedTextDescription?: string; description?: string }
    deliveryDate?:  UpsDeliveryDate[]
    deliveryTime?:  UpsDeliveryTime
    activity?:      UpsActivity[]
  }
  const pkg = (data as { trackResponse?: { shipment?: { package?: UpsPkg[] }[] } })
    ?.trackResponse?.shipment?.[0]?.package?.[0]

  const status = pkg?.currentStatus?.simplifiedTextDescription ?? pkg?.currentStatus?.description
  if (!status) throw new Error('UPS returned a response but no status was found for this tracking number.')

  // Tender date = first real carrier scan. UPS returns activity newest-first, so
  // walk oldest-first and take the earliest event that is not a pre-tender
  // "label created / ready for UPS" marker.
  const activity = pkg?.activity ?? []
  const firstScan = [...activity]
    .reverse()
    .find(a => !!a.date && !isPreTenderActivity(a))
  const shippedAt = firstScan ? parseUpsDate(firstScan.date, firstScan.time) : null

  const dates = pkg?.deliveryDate ?? []

  // DEL = actual delivery date (package delivered)
  const delEntry = dates.find(d => d.type === 'DEL')
  // SDD = scheduled, CMT = committed, RDD = rescheduled → all mean estimated delivery
  const estEntry = dates.find(d => ['SDD', 'CMT', 'RDD'].includes(d.type ?? ''))

  // Use the delivery time (end time) when available for the DEL entry
  const deliveryTimeStr = pkg?.deliveryTime?.type === 'DEL' ? pkg.deliveryTime.endTime : undefined

  const deliveredAt       = delEntry ? parseUpsDate(delEntry.date, deliveryTimeStr) : null
  const estimatedDelivery = estEntry ? parseUpsDate(estEntry.date)                  : null

  return { status, deliveredAt, estimatedDelivery, shippedAt }
}

// ─── FedEx Tracking ──────────────────────────────────────────────────────────

async function getFedExTrackingStatus(tracking: string): Promise<TrackingResult> {
  const token = await getFedExToken()

  let data: unknown
  try {
    const res = await axios.post(
      FEDEX_TRACK_URL,
      {
        includeDetailedScans: false,
        trackingInfo: [
          { trackingNumberInfo: { trackingNumber: tracking } },
        ],
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-locale': 'en_US',
        },
      },
    )
    data = res.data
  } catch (e: unknown) {
    const axiosErr = e as { response?: { status?: number; data?: { errors?: { code?: string; message?: string }[] } } }
    const msg = axiosErr?.response?.data?.errors?.[0]?.message
    throw new Error(msg ?? 'FedEx API request failed. Check your credentials and try again.')
  }

  interface FedExDatetime { dateTime?: string; type?: string }
  interface FedExScanEvent { date?: string; derivedStatus?: string; eventDescription?: string }
  interface FedExTrackResult {
    latestStatusDetail?: { code?: string; derivedCode?: string; statusByLocale?: string; description?: string }
    dateAndTimes?: FedExDatetime[]
    scanEvents?: FedExScanEvent[]
  }

  const result = (data as {
    output?: {
      completeTrackResults?: {
        trackResults?: FedExTrackResult[]
      }[]
    }
  })?.output?.completeTrackResults?.[0]?.trackResults?.[0]

  const status = result?.latestStatusDetail?.statusByLocale
    ?? result?.latestStatusDetail?.description
    ?? result?.scanEvents?.[0]?.derivedStatus
  if (!status) throw new Error('FedEx returned a response but no status was found for this tracking number.')

  const dates = result?.dateAndTimes ?? []

  // ACTUAL_DELIVERY = delivered, ESTIMATED_DELIVERY = ETA
  const delEntry = dates.find(d => d.type === 'ACTUAL_DELIVERY')
  const estEntry = dates.find(d => d.type === 'ESTIMATED_DELIVERY')
  // ACTUAL_PICKUP = tendered to FedEx; SHIP is the shipment/label date fallback
  const shipEntry = dates.find(d => d.type === 'ACTUAL_PICKUP') ?? dates.find(d => d.type === 'SHIP')

  const deliveredAt       = delEntry?.dateTime ? new Date(delEntry.dateTime) : null
  const estimatedDelivery = estEntry?.dateTime ? new Date(estEntry.dateTime) : null
  const shippedAt         = shipEntry?.dateTime ? new Date(shipEntry.dateTime) : null

  return { status, deliveredAt, estimatedDelivery, shippedAt }
}

// ─── Return Label Generation ──────────────────────────────────────────────────

export const RETURN_ADDRESS = {
  name:    'PRIME MOBILITY FBM RETURNS',
  line1:   '20 MERIDIAN RD',
  line2:   'UNIT 2',
  city:    'EATONTOWN',
  state:   'NJ',
  postal:  '07724',
  country: 'US',
} as const

// Outbound origin for WHOLESALE labels only (VRMA ships from its selected
// warehouse record; customer returns / MFN use RETURN_ADDRESS above).
export const WHOLESALE_SHIP_FROM = {
  name:    'OPEN LINE MOBILITY LTD',
  line1:   '20 MERIDIAN RD',
  line2:   'UNIT 2',
  city:    'EATONTOWN',
  state:   'NJ',
  postal:  '07724',
  country: 'US',
  phone:   '917-841-9444',
} as const

export const UPS_SERVICES = [
  { code: '03', label: 'UPS Ground' },
  { code: '02', label: 'UPS 2nd Day Air' },
  { code: '59', label: 'UPS 2nd Day Air A.M.' },
  { code: '13', label: 'UPS Next Day Air Saver' },
  { code: '01', label: 'UPS Next Day Air' },
  { code: '14', label: 'UPS Next Day Air Early' },
  { code: '12', label: 'UPS 3-Day Select' },
] as const

export interface ReturnLabelRequest {
  shipFromName:     string
  shipFromAddress1: string
  shipFromAddress2: string
  shipFromCity:     string
  shipFromState:    string
  shipFromPostal:   string
  shipFromCountry:  string
  serviceCode:      string
  weightValue:      number
  weightUnit:       'LBS' | 'OZS'
  length?:          number
  width?:           number
  height?:          number
  dimUnit?:         'IN' | 'CM'
  description?:     string
  referenceNumber?: string
  confirmation?:    'none' | 'delivery' | 'signature' | 'adult_signature'
}

// Map our confirmation values to UPS DeliveryConfirmation DCISType codes
// 1 = Delivery Confirmation (no signature), 2 = Signature Required, 3 = Adult Signature Required
function upsDeliveryConfirmation(confirmation?: string): { DeliveryConfirmation: { DCISType: string } } | Record<string, never> {
  if (!confirmation || confirmation === 'none') return {}
  const typeMap: Record<string, string> = { delivery: '1', signature: '2', adult_signature: '3' }
  const code = typeMap[confirmation]
  if (!code) return {}
  return { DeliveryConfirmation: { DCISType: code } }
}

/** Convert a base64 PNG label image into a 4×6 inch PDF (matching FedEx/ShipStation output).
 *  UPS often returns the label with an extra ~1" blank "doc tab" (e.g. a 1400×800
 *  7×4 image for a 6×4 label). We scale by the 4" SHORT side so the label is never
 *  distorted (no vertical squish) and let the trailing doc tab overflow the 4×6
 *  page bounds, where it's clipped — keeping the label content and barcodes 1:1. */
async function pngLabelToPdf(pngBase64: string): Promise<string> {
  const pngBytes = Buffer.from(pngBase64, 'base64')
  const pdf = await PDFDocument.create()
  const pngImage = await pdf.embedPng(pngBytes)

  const SHORT = 4 * 72  // 288 pt (the 4" side)
  const LONG  = 6 * 72  // 432 pt (the 6" side)
  const isLandscape = pngImage.width > pngImage.height

  if (isLandscape) {
    // Scale so the image height (4") fills the page short side; width (the 6" label
    // + any doc tab) is anchored at the leading edge and clipped at the 6" bound.
    const scale = SHORT / pngImage.height
    const page = pdf.addPage([LONG, SHORT])   // landscape 432 × 288
    page.drawImage(pngImage, { x: 0, y: 0, width: pngImage.width * scale, height: SHORT })
    page.setRotation(degrees(90))             // viewers render it portrait 4×6
  } else {
    // Portrait: scale so width (4") fills the short side; top-align so the label
    // content stays and any trailing tab overflows below the 6" bound (clipped).
    const scale = SHORT / pngImage.width
    const drawnHeight = pngImage.height * scale
    const page = pdf.addPage([SHORT, LONG])   // portrait 288 × 432
    page.drawImage(pngImage, { x: 0, y: LONG - drawnHeight, width: SHORT, height: drawnHeight })
  }

  const pdfBytes = await pdf.save()
  return Buffer.from(pdfBytes).toString('base64')
}

export interface ChargeLineItem {
  description: string
  amount:      string
  currency:    string
}

export interface ReturnLabelResult {
  trackingNumber:   string
  shipmentId:       string   // UPS ShipmentIdentificationNumber — needed to void
  labelBase64:      string   // base64-encoded label image (PNG from UPS, or PDF after conversion)
  labelFormat:      string   // 'PNG' | 'pdf'
  labelImageBase64?: string  // raw PNG from UPS (kept so the label can be saved as JPEG)
  labelImageFormat?: string  // 'PNG'
  shipmentCost?:    string   // total charge from UPS (e.g. "12.50")
  currency?:        string   // e.g. "USD"
  chargeBreakdown?: ChargeLineItem[]  // itemised line items making up the total
}

/**
 * Generate a UPS return shipping label.
 * Shipper = our warehouse (billed to our account).
 * ShipFrom = buyer's address.
 * ShipTo = our warehouse.
 */
// Sanitise an address line for the UPS Shipping API:
// - Trim whitespace
// - Collapse repeated spaces
// - Strip characters UPS rejects (anything outside printable ASCII/Latin-1)
// - Truncate to 35 chars (UPS max for AddressLine)
function sanitizeAddressLine(raw: string): string {
  return raw
    .trim()
    .replace(/[^\x20-\x7E\u00C0-\u024F]/g, '')   // keep printable ASCII + Latin accents
    .replace(/\s{2,}/g, ' ')
    .slice(0, 35)
}

export async function generateReturnLabel(req: ReturnLabelRequest, upsCredentialId?: string): Promise<ReturnLabelResult> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) {
    throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  }

  const token = await getUPSToken(creds)

  const line1 = sanitizeAddressLine(req.shipFromAddress1)
  if (!line1) {
    throw new Error('Ship-from address line 1 is empty after cleanup. Please enter a valid street address.')
  }
  const addressLines = [line1]
  const line2 = req.shipFromAddress2?.trim() ? sanitizeAddressLine(req.shipFromAddress2) : ''
  if (line2) addressLines.push(line2)

  const dimUnitDesc   = (req.dimUnit ?? 'IN') === 'CM' ? 'Centimeters' : 'Inches'
  const weightUnitDesc = req.weightUnit === 'OZS' ? 'Ounces' : 'Pounds'

  const body = {
    ShipmentRequest: {
      Request: {
        RequestOption: 'nonvalidate',
        TransactionReference: { CustomerContext: req.referenceNumber ?? 'return-label' },
      },
      Shipment: {
        Description: req.description ?? 'Return Shipment',
        Shipper: {
          Name:          sanitizeAddressLine(req.shipFromName) || 'Customer',
          ShipperNumber: accountNumber,
          Address: {
            AddressLine:       addressLines,
            City:              sanitizeAddressLine(req.shipFromCity),
            StateProvinceCode: req.shipFromState?.trim().slice(0, 2),
            PostalCode:        req.shipFromPostal?.trim().replace(/[^0-9-]/g, '').slice(0, 10),
            CountryCode:       req.shipFromCountry?.trim() || 'US',
          },
        },
        ShipTo: {
          Name: RETURN_ADDRESS.name,
          Address: {
            AddressLine:       [RETURN_ADDRESS.line1, RETURN_ADDRESS.line2],
            City:              RETURN_ADDRESS.city,
            StateProvinceCode: RETURN_ADDRESS.state,
            PostalCode:        RETURN_ADDRESS.postal,
            CountryCode:       RETURN_ADDRESS.country,
          },
        },
        Service: {
          Code:        req.serviceCode,
          Description: UPS_SERVICES.find(s => s.code === req.serviceCode)?.label ?? '',
        },
        PaymentInformation: {
          ShipmentCharge: {
            Type:        '01',
            BillShipper: { AccountNumber: accountNumber },
          },
        },
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
        Package: {
          Description: req.description ?? 'Return Shipment',
          Packaging: {
            Code:        '02',
            Description: 'Customer Supplied Package',
          },
          ...(req.length && req.width && req.height ? {
            Dimensions: {
              UnitOfMeasurement: { Code: req.dimUnit ?? 'IN', Description: dimUnitDesc },
              Length: String(req.length),
              Width:  String(req.width),
              Height: String(req.height),
            },
          } : {}),
          PackageWeight: {
            UnitOfMeasurement: { Code: req.weightUnit, Description: weightUnitDesc },
            Weight: String(req.weightValue),
          },
          ...Object.keys(upsDeliveryConfirmation(req.confirmation)).length > 0
            ? { PackageServiceOptions: upsDeliveryConfirmation(req.confirmation) }
            : {},
          ...(req.referenceNumber ? {
            ReferenceNumber: { Code: 'IK', Value: req.referenceNumber },
          } : {}),
        },
      },
      LabelSpecification: {
        LabelImageFormat: { Code: 'PNG', Description: 'PNG' },
        LabelStockSize:   { Height: '6', Width: '4' },
        HTTPUserAgent:    'Mozilla/4.5',
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(UPS_SHIP_URL, body, {
      headers: {
        Authorization:    `Bearer ${token}`,
        transId:          `return-label-${Date.now()}`,
        transactionSrc:   'RefundAuditor',
        'Content-Type':   'application/json',
      },
    })
    data = res.data
  } catch (e: unknown) {
    const axiosErr = e as { response?: { status?: number; data?: unknown } }
    const resData  = axiosErr?.response?.data as Record<string, unknown> | undefined

    console.error('[UPS Ship] error response:', JSON.stringify(resData, null, 2))

    // Try nested UPS error format: response.errors[].message
    const errors = (resData?.response as { errors?: { code?: string; message?: string }[] })?.errors ?? []
    const firstErr = errors[0]

    if (firstErr?.message) {
      const code = firstErr.code ? ` [${firstErr.code}]` : ''
      throw new Error(`UPS${code}: ${firstErr.message}`)
    }

    throw new Error(`UPS label generation failed (HTTP ${axiosErr?.response?.status ?? 'unknown'}). Check server logs for details.`)
  }

  interface UpsMonetary { MonetaryValue?: string; CurrencyCode?: string }
  interface UpsItemizedCharge extends UpsMonetary { Code?: string; Description?: string }

  const results = (data as {
    ShipmentResponse?: {
      ShipmentResults?: {
        ShipmentIdentificationNumber?: string
        ShipmentCharges?: {
          TransportationCharges?:  UpsMonetary
          ServiceOptionsCharges?:  UpsMonetary
          TotalCharges?:           UpsMonetary
        }
        NegotiatedRateCharges?: {
          ItemizedCharges?: UpsItemizedCharge | UpsItemizedCharge[]
          TotalCharge?:     UpsMonetary
        }
        PackageResults?: { TrackingNumber?: string; ShippingLabel?: { GraphicImage?: string } } |
                         { TrackingNumber?: string; ShippingLabel?: { GraphicImage?: string } }[]
      }
    }
  })?.ShipmentResponse?.ShipmentResults

  const pkg = Array.isArray(results?.PackageResults) ? results.PackageResults[0] : results?.PackageResults
  const trackingNumber = pkg?.TrackingNumber ?? results?.ShipmentIdentificationNumber ?? ''
  const shipmentId     = results?.ShipmentIdentificationNumber ?? trackingNumber
  const labelBase64    = pkg?.ShippingLabel?.GraphicImage ?? ''

  if (!labelBase64) throw new Error('UPS returned a response but no label image was found.')

  // Prefer negotiated rates (account-level pricing) over published rates
  const chargeBlock  = results?.NegotiatedRateCharges?.TotalCharge ?? results?.ShipmentCharges?.TotalCharges
  const shipmentCost = chargeBlock?.MonetaryValue
  const currency     = chargeBlock?.CurrencyCode ?? 'USD'

  // Build itemised charge breakdown ─────────────────────────────────────────
  const breakdown: ChargeLineItem[] = []

  const addLine = (description: string, m?: UpsMonetary) => {
    if (m?.MonetaryValue && parseFloat(m.MonetaryValue) > 0)
      breakdown.push({ description, amount: m.MonetaryValue, currency: m.CurrencyCode ?? currency })
  }

  addLine('Transportation', results?.ShipmentCharges?.TransportationCharges)
  addLine('Service Options', results?.ShipmentCharges?.ServiceOptionsCharges)

  // Itemized surcharges from negotiated rate block (fuel, DAS, residential, etc.)
  const rawItems = results?.NegotiatedRateCharges?.ItemizedCharges
  const items: UpsItemizedCharge[] = rawItems
    ? (Array.isArray(rawItems) ? rawItems : [rawItems])
    : []
  for (const item of items) {
    const label = item.Description ?? (item.Code ? `Surcharge (${item.Code})` : 'Surcharge')
    addLine(label, item)
  }

  const pdfBase64 = await pngLabelToPdf(labelBase64)

  return {
    trackingNumber, shipmentId, labelBase64: pdfBase64, labelFormat: 'pdf',
    labelImageBase64: labelBase64, labelImageFormat: 'PNG',
    shipmentCost, currency,
    chargeBreakdown: breakdown.length > 0 ? breakdown : undefined,
  }
}

// ─── Outbound Label Generation (warehouse → customer) ────────────────────────

/**
 * Generate a UPS outbound shipping label.
 * Shipper = our warehouse (billed to our account).
 * ShipTo = customer address.
 */
export async function generateOutboundLabel(req: ReturnLabelRequest, upsCredentialId?: string): Promise<ReturnLabelResult> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) {
    throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  }

  const token = await getUPSToken(creds)

  const line1 = sanitizeAddressLine(req.shipFromAddress1)
  if (!line1) {
    throw new Error('Ship-to address line 1 is empty after cleanup. Please enter a valid street address.')
  }
  const customerAddressLines = [line1]
  const line2 = req.shipFromAddress2?.trim() ? sanitizeAddressLine(req.shipFromAddress2) : ''
  if (line2) customerAddressLines.push(line2)

  const dimUnitDesc   = (req.dimUnit ?? 'IN') === 'CM' ? 'Centimeters' : 'Inches'
  const weightUnitDesc = req.weightUnit === 'OZS' ? 'Ounces' : 'Pounds'

  const body = {
    ShipmentRequest: {
      Request: {
        RequestOption: 'nonvalidate',
        TransactionReference: { CustomerContext: req.referenceNumber ?? 'outbound-label' },
      },
      Shipment: {
        Description: req.description ?? 'Outbound Shipment',
        Shipper: {
          Name:          RETURN_ADDRESS.name,
          ShipperNumber: accountNumber,
          Address: {
            AddressLine:       [RETURN_ADDRESS.line1, RETURN_ADDRESS.line2],
            City:              RETURN_ADDRESS.city,
            StateProvinceCode: RETURN_ADDRESS.state,
            PostalCode:        RETURN_ADDRESS.postal,
            CountryCode:       RETURN_ADDRESS.country,
          },
        },
        ShipTo: {
          Name: sanitizeAddressLine(req.shipFromName) || 'Customer',
          Address: {
            AddressLine:       customerAddressLines,
            City:              sanitizeAddressLine(req.shipFromCity),
            StateProvinceCode: req.shipFromState?.trim().slice(0, 2),
            PostalCode:        req.shipFromPostal?.trim().replace(/[^0-9-]/g, '').slice(0, 10),
            CountryCode:       req.shipFromCountry?.trim() || 'US',
          },
        },
        Service: {
          Code:        req.serviceCode,
          Description: UPS_SERVICES.find(s => s.code === req.serviceCode)?.label ?? '',
        },
        PaymentInformation: {
          ShipmentCharge: {
            Type:        '01',
            BillShipper: { AccountNumber: accountNumber },
          },
        },
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
        Package: {
          Description: req.description ?? 'Outbound Shipment',
          Packaging: {
            Code:        '02',
            Description: 'Customer Supplied Package',
          },
          ...(req.length && req.width && req.height ? {
            Dimensions: {
              UnitOfMeasurement: { Code: req.dimUnit ?? 'IN', Description: dimUnitDesc },
              Length: String(req.length),
              Width:  String(req.width),
              Height: String(req.height),
            },
          } : {}),
          PackageWeight: {
            UnitOfMeasurement: { Code: req.weightUnit, Description: weightUnitDesc },
            Weight: String(req.weightValue),
          },
          ...Object.keys(upsDeliveryConfirmation(req.confirmation)).length > 0
            ? { PackageServiceOptions: upsDeliveryConfirmation(req.confirmation) }
            : {},
          ...(req.referenceNumber ? {
            ReferenceNumber: { Code: 'IK', Value: req.referenceNumber },
          } : {}),
        },
      },
      LabelSpecification: {
        LabelImageFormat: { Code: 'PNG', Description: 'PNG' },
        LabelStockSize:   { Height: '6', Width: '4' },
        HTTPUserAgent:    'Mozilla/4.5',
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(UPS_SHIP_URL, body, {
      headers: {
        Authorization:    `Bearer ${token}`,
        transId:          `outbound-label-${Date.now()}`,
        transactionSrc:   'RefundAuditor',
        'Content-Type':   'application/json',
      },
    })
    data = res.data
  } catch (e: unknown) {
    const axiosErr = e as { response?: { status?: number; data?: unknown } }
    const resData  = axiosErr?.response?.data as Record<string, unknown> | undefined

    console.error('[UPS Ship Outbound] error response:', JSON.stringify(resData, null, 2))

    const errors = (resData?.response as { errors?: { code?: string; message?: string }[] })?.errors ?? []
    const firstErr = errors[0]

    if (firstErr?.message) {
      const code = firstErr.code ? ` [${firstErr.code}]` : ''
      throw new Error(`UPS${code}: ${firstErr.message}`)
    }

    throw new Error(`UPS label generation failed (HTTP ${axiosErr?.response?.status ?? 'unknown'}). Check server logs for details.`)
  }

  interface UpsMonetary { MonetaryValue?: string; CurrencyCode?: string }
  interface UpsItemizedCharge extends UpsMonetary { Code?: string; Description?: string }

  const results = (data as {
    ShipmentResponse?: {
      ShipmentResults?: {
        ShipmentIdentificationNumber?: string
        ShipmentCharges?: {
          TransportationCharges?:  UpsMonetary
          ServiceOptionsCharges?:  UpsMonetary
          TotalCharges?:           UpsMonetary
        }
        NegotiatedRateCharges?: {
          ItemizedCharges?: UpsItemizedCharge | UpsItemizedCharge[]
          TotalCharge?:     UpsMonetary
        }
        PackageResults?: { TrackingNumber?: string; ShippingLabel?: { GraphicImage?: string } } |
                         { TrackingNumber?: string; ShippingLabel?: { GraphicImage?: string } }[]
      }
    }
  })?.ShipmentResponse?.ShipmentResults

  const pkg = Array.isArray(results?.PackageResults) ? results.PackageResults[0] : results?.PackageResults
  const trackingNumber = pkg?.TrackingNumber ?? results?.ShipmentIdentificationNumber ?? ''
  const shipmentId     = results?.ShipmentIdentificationNumber ?? trackingNumber
  const labelBase64    = pkg?.ShippingLabel?.GraphicImage ?? ''

  if (!labelBase64) throw new Error('UPS returned a response but no label image was found.')

  const chargeBlock  = results?.NegotiatedRateCharges?.TotalCharge ?? results?.ShipmentCharges?.TotalCharges
  const shipmentCost = chargeBlock?.MonetaryValue
  const currency     = chargeBlock?.CurrencyCode ?? 'USD'

  const breakdown: ChargeLineItem[] = []
  const addLine = (description: string, m?: UpsMonetary) => {
    if (m?.MonetaryValue && parseFloat(m.MonetaryValue) > 0)
      breakdown.push({ description, amount: m.MonetaryValue, currency: m.CurrencyCode ?? currency })
  }

  addLine('Transportation', results?.ShipmentCharges?.TransportationCharges)
  addLine('Service Options', results?.ShipmentCharges?.ServiceOptionsCharges)

  const rawItems = results?.NegotiatedRateCharges?.ItemizedCharges
  const items: UpsItemizedCharge[] = rawItems
    ? (Array.isArray(rawItems) ? rawItems : [rawItems])
    : []
  for (const item of items) {
    const label = item.Description ?? (item.Code ? `Surcharge (${item.Code})` : 'Surcharge')
    addLine(label, item)
  }

  const pdfBase64 = await pngLabelToPdf(labelBase64)

  return {
    trackingNumber, shipmentId, labelBase64: pdfBase64, labelFormat: 'pdf',
    labelImageBase64: labelBase64, labelImageFormat: 'PNG',
    shipmentCost, currency,
    chargeBreakdown: breakdown.length > 0 ? breakdown : undefined,
  }
}

// ─── Multi-piece Label Generation (arbitrary ship-from → ship-to) ─────────────
// Used for Vendor Returns (RTV): ship from a selected warehouse to the vendor's
// RMA address, with one or more packages. Additive — does not touch the
// single-piece return/outbound flows above.

export interface MultiPieceAddress {
  name: string
  company?: string
  address1: string
  address2?: string
  city: string
  state: string
  postal: string
  country: string
  phone?: string
}
export interface MultiPiecePackage {
  weightValue: number
  weightUnit: 'LBS' | 'OZS'
  length?: number
  width?: number
  height?: number
  dimUnit?: 'IN' | 'CM'
}
export interface MultiPieceLabelRequest {
  shipFrom: MultiPieceAddress
  shipTo: MultiPieceAddress
  serviceCode: string
  packages: MultiPiecePackage[]
  confirmation?: 'none' | 'delivery' | 'signature' | 'adult_signature'
  referenceNumber?: string
  description?: string
}
export interface MultiPieceLabelPiece {
  trackingNumber: string
  labelBase64: string
  labelFormat: string
}
export interface MultiPieceLabelResult {
  shipmentId: string
  shipmentCost?: string
  currency?: string
  chargeBreakdown?: ChargeLineItem[]
  pieces: MultiPieceLabelPiece[]
}

export async function generateUpsMultiPieceLabels(
  req: MultiPieceLabelRequest,
  upsCredentialId?: string,
): Promise<MultiPieceLabelResult> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  if (!req.packages.length) throw new Error('At least one package is required.')

  const token = await getUPSToken(creds)

  const buildAddr = (a: MultiPieceAddress) => {
    const l1 = sanitizeAddressLine(a.address1)
    if (!l1) throw new Error('An address line 1 is empty after cleanup. Please enter a valid street address.')
    const lines = [l1]
    const l2 = a.address2?.trim() ? sanitizeAddressLine(a.address2) : ''
    if (l2) lines.push(l2)
    // UPS prints `Name` as the primary line and `AttentionName` beneath it. For a
    // commercial shipment the company belongs on the primary line with the contact
    // person as the attention name — so when both exist, don't drop the company.
    const company = a.company?.trim() ? sanitizeAddressLine(a.company) : ''
    const person  = a.name?.trim()    ? sanitizeAddressLine(a.name)    : ''
    const primaryName = company || person || 'N/A'
    return {
      Name: primaryName || 'N/A',
      ...(company && person && person !== company ? { AttentionName: person } : {}),
      ...(a.phone?.trim() ? { Phone: { Number: a.phone.trim().replace(/[^0-9]/g, '').slice(0, 15) } } : {}),
      Address: {
        AddressLine: lines,
        City: sanitizeAddressLine(a.city),
        StateProvinceCode: a.state?.trim().slice(0, 2),
        PostalCode: a.postal?.trim().replace(/[^0-9A-Za-z-]/g, '').slice(0, 10),
        CountryCode: a.country?.trim() || 'US',
      },
    }
  }

  // UPS placement rule: for US-domestic shipments DeliveryConfirmation (incl.
  // signature) goes at the PACKAGE level (PackageServiceOptions). For international
  // it goes at the SHIPMENT level (ShipmentServiceOptions) — using the wrong level
  // yields "accessory options unavailable between the selected locations".
  const confObj = upsDeliveryConfirmation(req.confirmation)
  const hasConf = Object.keys(confObj).length > 0
  const toUS = (req.shipTo.country ?? 'US').trim().toUpperCase() === 'US'
  const fromUS = (req.shipFrom.country ?? 'US').trim().toUpperCase() === 'US'
  const isDomesticUS = toUS && fromUS

  const buildPackage = (p: MultiPiecePackage) => {
    const dimUnitDesc = (p.dimUnit ?? 'IN') === 'CM' ? 'Centimeters' : 'Inches'
    const weightUnitDesc = p.weightUnit === 'OZS' ? 'Ounces' : 'Pounds'
    return {
      Description: req.description ?? 'Vendor Return',
      Packaging: { Code: '02', Description: 'Customer Supplied Package' },
      ...(p.length && p.width && p.height ? {
        Dimensions: {
          UnitOfMeasurement: { Code: p.dimUnit ?? 'IN', Description: dimUnitDesc },
          Length: String(p.length), Width: String(p.width), Height: String(p.height),
        },
      } : {}),
      PackageWeight: {
        UnitOfMeasurement: { Code: p.weightUnit, Description: weightUnitDesc },
        Weight: String(p.weightValue),
      },
      ...(hasConf && isDomesticUS ? { PackageServiceOptions: confObj } : {}),
      ...(req.referenceNumber ? { ReferenceNumber: { Code: 'IK', Value: req.referenceNumber } } : {}),
    }
  }

  // UPS prints only a single address line for the Shipper/return block, so fold
  // the ship-from's line 2 (e.g. "Unit 2") into line 1 so it appears on the label.
  const shipFromForLabel: MultiPieceAddress = req.shipFrom.address2?.trim()
    ? { ...req.shipFrom, address1: `${req.shipFrom.address1} ${req.shipFrom.address2}`.trim(), address2: undefined }
    : req.shipFrom
  const shipper = buildAddr(shipFromForLabel)
  const body = {
    ShipmentRequest: {
      Request: {
        RequestOption: 'nonvalidate',
        TransactionReference: { CustomerContext: req.referenceNumber ?? 'vendor-return' },
      },
      Shipment: {
        Description: req.description ?? 'Vendor Return',
        Shipper: { ...shipper, ShipperNumber: accountNumber },
        ShipFrom: shipper,
        ShipTo: buildAddr(req.shipTo),
        Service: {
          Code: req.serviceCode,
          Description: UPS_SERVICES.find(s => s.code === req.serviceCode)?.label ?? '',
        },
        PaymentInformation: { ShipmentCharge: { Type: '01', BillShipper: { AccountNumber: accountNumber } } },
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
        ...(hasConf && !isDomesticUS ? { ShipmentServiceOptions: confObj } : {}),
        Package: req.packages.map(buildPackage),
      },
      LabelSpecification: {
        LabelImageFormat: { Code: 'PNG', Description: 'PNG' },
        LabelStockSize: { Height: '6', Width: '4' },
        HTTPUserAgent: 'Mozilla/4.5',
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(UPS_SHIP_URL, body, {
      headers: {
        Authorization: `Bearer ${token}`,
        transId: `vendor-return-${Date.now()}`,
        transactionSrc: 'RefundAuditor',
        'Content-Type': 'application/json',
      },
    })
    data = res.data
  } catch (e: unknown) {
    const axiosErr = e as { response?: { status?: number; data?: unknown } }
    const resData = axiosErr?.response?.data as Record<string, unknown> | undefined
    console.error('[UPS Ship Multi-piece] error response:', JSON.stringify(resData, null, 2))
    const errors = (resData?.response as { errors?: { code?: string; message?: string }[] })?.errors ?? []
    const firstErr = errors[0]
    if (firstErr?.message) {
      throw new Error(`UPS${firstErr.code ? ` [${firstErr.code}]` : ''}: ${firstErr.message}`)
    }
    throw new Error(`UPS label generation failed (HTTP ${axiosErr?.response?.status ?? 'unknown'}). Check server logs for details.`)
  }

  interface UpsMonetary { MonetaryValue?: string; CurrencyCode?: string }
  interface UpsItemizedCharge extends UpsMonetary { Code?: string; Description?: string }
  type UpsPkg = { TrackingNumber?: string; ShippingLabel?: { GraphicImage?: string } }

  const results = (data as {
    ShipmentResponse?: {
      ShipmentResults?: {
        ShipmentIdentificationNumber?: string
        ShipmentCharges?: { TransportationCharges?: UpsMonetary; ServiceOptionsCharges?: UpsMonetary; TotalCharges?: UpsMonetary }
        NegotiatedRateCharges?: { ItemizedCharges?: UpsItemizedCharge | UpsItemizedCharge[]; TotalCharge?: UpsMonetary }
        PackageResults?: UpsPkg | UpsPkg[]
      }
    }
  })?.ShipmentResponse?.ShipmentResults

  const rawPkgs = results?.PackageResults
  const pkgArr: UpsPkg[] = Array.isArray(rawPkgs) ? rawPkgs : rawPkgs ? [rawPkgs] : []
  if (pkgArr.length === 0) throw new Error('UPS returned a response but no package labels were found.')

  const shipmentId = results?.ShipmentIdentificationNumber ?? pkgArr[0]?.TrackingNumber ?? ''
  const pieces: MultiPieceLabelPiece[] = []
  for (const pk of pkgArr) {
    const img = pk?.ShippingLabel?.GraphicImage
    if (!pk?.TrackingNumber || !img) throw new Error('A UPS package result was missing a tracking number or label image.')
    pieces.push({ trackingNumber: pk.TrackingNumber, labelBase64: await pngLabelToPdf(img), labelFormat: 'pdf' })
  }

  const chargeBlock = results?.NegotiatedRateCharges?.TotalCharge ?? results?.ShipmentCharges?.TotalCharges
  const shipmentCost = chargeBlock?.MonetaryValue
  const currency = chargeBlock?.CurrencyCode ?? 'USD'

  const breakdown: ChargeLineItem[] = []
  const addLine = (description: string, m?: UpsMonetary) => {
    if (m?.MonetaryValue && parseFloat(m.MonetaryValue) > 0) breakdown.push({ description, amount: m.MonetaryValue, currency: m.CurrencyCode ?? currency })
  }
  addLine('Transportation', results?.ShipmentCharges?.TransportationCharges)
  addLine('Service Options', results?.ShipmentCharges?.ServiceOptionsCharges)
  const rawItems = results?.NegotiatedRateCharges?.ItemizedCharges
  const itemized: UpsItemizedCharge[] = rawItems ? (Array.isArray(rawItems) ? rawItems : [rawItems]) : []
  for (const item of itemized) addLine(item.Description ?? (item.Code ? `Surcharge (${item.Code})` : 'Surcharge'), item)

  return { shipmentId, shipmentCost, currency, chargeBreakdown: breakdown.length > 0 ? breakdown : undefined, pieces }
}

/** Rate a multi-piece shipment (ship-from → ship-to) without buying a label. */
export async function getUpsMultiPieceRate(req: MultiPieceLabelRequest, upsCredentialId?: string): Promise<{ total: number; currency: string }> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  const token = await getUPSToken(creds)

  const addr = (a: MultiPieceAddress) => {
    const l1 = sanitizeAddressLine(a.address1); const lines = [l1]
    if (a.address2?.trim()) { const l2 = sanitizeAddressLine(a.address2); if (l2) lines.push(l2) }
    return { Name: sanitizeAddressLine(a.name || a.company || 'N/A') || 'N/A', Address: { AddressLine: lines, City: sanitizeAddressLine(a.city), StateProvinceCode: a.state?.trim().slice(0, 2), PostalCode: a.postal?.trim().replace(/[^0-9A-Za-z-]/g, '').slice(0, 10), CountryCode: a.country?.trim() || 'US' } }
  }
  // Signature/delivery confirmation surcharge: same placement rule as the label
  // buy — PACKAGE level for US domestic, SHIPMENT level for international — so the
  // quote matches the label and avoids "accessory options unavailable".
  const confObj = upsDeliveryConfirmation(req.confirmation)
  const hasConf = Object.keys(confObj).length > 0
  const toUS = (req.shipTo.country ?? 'US').trim().toUpperCase() === 'US'
  const fromUS = (req.shipFrom.country ?? 'US').trim().toUpperCase() === 'US'
  const isDomesticUS = toUS && fromUS

  const shipper = addr(req.shipFrom)
  const body = {
    RateRequest: {
      Request: { RequestOption: 'Rate', TransactionReference: { CustomerContext: 'rtv-rate' } },
      Shipment: {
        Shipper: { ...shipper, ShipperNumber: accountNumber },
        ShipFrom: shipper,
        ShipTo: addr(req.shipTo),
        Service: { Code: req.serviceCode },
        ...(hasConf && !isDomesticUS ? { ShipmentServiceOptions: confObj } : {}),
        Package: req.packages.map(p => ({
          PackagingType: { Code: '02' },
          ...(p.length && p.width && p.height ? { Dimensions: { UnitOfMeasurement: { Code: p.dimUnit ?? 'IN' }, Length: String(p.length), Width: String(p.width), Height: String(p.height) } } : {}),
          PackageWeight: { UnitOfMeasurement: { Code: p.weightUnit }, Weight: String(p.weightValue) },
          ...(hasConf && isDomesticUS ? { PackageServiceOptions: confObj } : {}),
        })),
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(UPS_RATE_URL, body, { headers: { Authorization: `Bearer ${token}`, transId: `rtv-rate-${Date.now()}`, transactionSrc: 'RefundAuditor', 'Content-Type': 'application/json' } })
    data = res.data
  } catch (e: unknown) {
    const axiosErr = e as { response?: { data?: { response?: { errors?: { message?: string }[] } } } }
    throw new Error(axiosErr?.response?.data?.response?.errors?.[0]?.message || 'UPS rate request failed.')
  }
  const rr = (data as { RateResponse?: { RatedShipment?: unknown } })?.RateResponse?.RatedShipment
  const rated = (Array.isArray(rr) ? rr[0] : rr) as { TotalCharges?: { MonetaryValue?: string; CurrencyCode?: string }; NegotiatedRateCharges?: { TotalCharge?: { MonetaryValue?: string; CurrencyCode?: string } } } | undefined
  const block = rated?.NegotiatedRateCharges?.TotalCharge ?? rated?.TotalCharges
  const total = block?.MonetaryValue ? parseFloat(block.MonetaryValue) : NaN
  if (!Number.isFinite(total)) throw new Error('UPS returned no rate for this service.')
  return { total, currency: block?.CurrencyCode ?? 'USD' }
}

// ─── Outbound Rate Quote ──────────────────────────────────────────────────────

/**
 * Fetch a UPS rate quote for an outbound shipment (warehouse → customer).
 */
export async function getOutboundRateQuote(req: ReturnLabelRequest, upsCredentialId?: string): Promise<RateQuoteResult> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) {
    throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  }

  const token = await getUPSToken(creds)

  const custLine1 = sanitizeAddressLine(req.shipFromAddress1)
  const customerAddressLines = [custLine1]
  const custLine2 = req.shipFromAddress2?.trim() ? sanitizeAddressLine(req.shipFromAddress2) : ''
  if (custLine2) customerAddressLines.push(custLine2)

  const body = {
    RateRequest: {
      Request: {
        RequestOption: 'Rate',
        TransactionReference: { CustomerContext: 'outbound-rate-quote' },
      },
      Shipment: {
        Shipper: {
          Name:          RETURN_ADDRESS.name,
          ShipperNumber: accountNumber,
          Address: {
            AddressLine:       [RETURN_ADDRESS.line1, RETURN_ADDRESS.line2],
            City:              RETURN_ADDRESS.city,
            StateProvinceCode: RETURN_ADDRESS.state,
            PostalCode:        RETURN_ADDRESS.postal,
            CountryCode:       RETURN_ADDRESS.country,
          },
        },
        ShipTo: {
          Name: sanitizeAddressLine(req.shipFromName) || 'Customer',
          Address: {
            AddressLine:       customerAddressLines,
            City:              sanitizeAddressLine(req.shipFromCity),
            StateProvinceCode: req.shipFromState?.trim().slice(0, 2),
            PostalCode:        req.shipFromPostal?.trim().replace(/[^0-9-]/g, '').slice(0, 10),
            CountryCode:       req.shipFromCountry?.trim() || 'US',
          },
        },
        Service: { Code: req.serviceCode },
        Package: [
          {
            PackagingType: { Code: '02' },
            ...(req.length && req.width && req.height ? {
              Dimensions: {
                UnitOfMeasurement: { Code: req.dimUnit ?? 'IN' },
                Length: String(req.length),
                Width:  String(req.width),
                Height: String(req.height),
              },
            } : {}),
            PackageWeight: {
              UnitOfMeasurement: { Code: req.weightUnit },
              Weight: String(req.weightValue),
            },
          },
        ],
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(UPS_RATE_URL, body, {
      headers: {
        Authorization:  `Bearer ${token}`,
        transId:        `outbound-rate-${Date.now()}`,
        transactionSrc: 'RefundAuditor',
        'Content-Type': 'application/json',
      },
    })
    data = res.data
  } catch (e: unknown) {
    const axiosErr  = e as { response?: { status?: number; data?: { response?: { errors?: { code?: string; message?: string }[] } } } }
    const upsErrors = axiosErr?.response?.data?.response?.errors ?? []
    const firstMsg  = upsErrors[0]?.message ?? ''
    const firstCode = upsErrors[0]?.code ?? ''

    if (firstCode === '250003' || /invalid auth/i.test(firstMsg) || axiosErr?.response?.status === 401) {
      throw new Error(
        'UPS returned "Invalid Authentication Information". ' +
        'Your UPS developer app likely does not have the Rating API product enabled. ' +
        'Go to developer.ups.com → My Apps → edit your app → add the "Rating" product, then re-save your credentials in Settings → UPS API.'
      )
    }

    throw new Error(firstMsg || 'UPS Rating API request failed.')
  }

  const rated = (data as {
    RateResponse?: {
      RatedShipment?: {
        TotalCharges?:          { MonetaryValue?: string; CurrencyCode?: string }
        NegotiatedRateCharges?: { TotalCharge?: { MonetaryValue?: string; CurrencyCode?: string } }
      }
    }
  })?.RateResponse?.RatedShipment

  const publishedRate  = rated?.TotalCharges?.MonetaryValue ?? ''
  const currency       = rated?.TotalCharges?.CurrencyCode ?? 'USD'
  const negotiatedRate = rated?.NegotiatedRateCharges?.TotalCharge?.MonetaryValue ?? null

  if (!publishedRate) throw new Error('UPS returned a rate response but no charge was found.')

  const serviceLabel = UPS_SERVICES.find(s => s.code === req.serviceCode)?.label ?? req.serviceCode

  return { publishedRate, negotiatedRate, currency, serviceCode: req.serviceCode, serviceLabel }
}

// ─── Rate Quote ───────────────────────────────────────────────────────────────

export interface RateQuoteResult {
  publishedRate:  string   // standard published rate
  negotiatedRate: string | null  // account-level rate (if available)
  currency:       string
  serviceCode:    string
  serviceLabel:   string
}

/**
 * Fetch a UPS rate quote for a return shipment without purchasing a label.
 * Uses the same address/package parameters as generateReturnLabel.
 */
export async function getRateQuote(req: ReturnLabelRequest, upsCredentialId?: string): Promise<RateQuoteResult> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) {
    throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  }

  const token = await getUPSToken(creds)

  const rateLine1 = sanitizeAddressLine(req.shipFromAddress1)
  const addressLines = [rateLine1]
  const rateLine2 = req.shipFromAddress2?.trim() ? sanitizeAddressLine(req.shipFromAddress2) : ''
  if (rateLine2) addressLines.push(rateLine2)

  const body = {
    RateRequest: {
      Request: {
        RequestOption: 'Rate',
        TransactionReference: { CustomerContext: 'rate-quote' },
      },
      Shipment: {
        Shipper: {
          Name:          sanitizeAddressLine(req.shipFromName) || 'Customer',
          ShipperNumber: accountNumber,
          Address: {
            AddressLine:       addressLines,
            City:              sanitizeAddressLine(req.shipFromCity),
            StateProvinceCode: req.shipFromState?.trim().slice(0, 2),
            PostalCode:        req.shipFromPostal?.trim().replace(/[^0-9-]/g, '').slice(0, 10),
            CountryCode:       req.shipFromCountry?.trim() || 'US',
          },
        },
        ShipTo: {
          Name: RETURN_ADDRESS.name,
          Address: {
            AddressLine:       [RETURN_ADDRESS.line1, RETURN_ADDRESS.line2],
            City:              RETURN_ADDRESS.city,
            StateProvinceCode: RETURN_ADDRESS.state,
            PostalCode:        RETURN_ADDRESS.postal,
            CountryCode:       RETURN_ADDRESS.country,
          },
        },
        Service: { Code: req.serviceCode },
        Package: [
          {
            PackagingType: { Code: '02' },
            ...(req.length && req.width && req.height ? {
              Dimensions: {
                UnitOfMeasurement: { Code: req.dimUnit ?? 'IN' },
                Length: String(req.length),
                Width:  String(req.width),
                Height: String(req.height),
              },
            } : {}),
            PackageWeight: {
              UnitOfMeasurement: { Code: req.weightUnit },
              Weight: String(req.weightValue),
            },
          },
        ],
        // Request negotiated rates — included only when account supports it;
        // UPS silently ignores this if negotiated rates aren't enabled.
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(UPS_RATE_URL, body, {
      headers: {
        Authorization:  `Bearer ${token}`,
        transId:        `rate-quote-${Date.now()}`,
        transactionSrc: 'RefundAuditor',
        'Content-Type': 'application/json',
      },
    })
    data = res.data
  } catch (e: unknown) {
    const axiosErr  = e as { response?: { status?: number; data?: { response?: { errors?: { code?: string; message?: string }[] } } } }
    const upsErrors = axiosErr?.response?.data?.response?.errors ?? []
    const firstMsg  = upsErrors[0]?.message ?? ''
    const firstCode = upsErrors[0]?.code ?? ''

    // 250003 = invalid auth / app not subscribed to this API product
    if (firstCode === '250003' || /invalid auth/i.test(firstMsg) || axiosErr?.response?.status === 401) {
      throw new Error(
        'UPS returned "Invalid Authentication Information". ' +
        'Your UPS developer app likely does not have the Rating API product enabled. ' +
        'Go to developer.ups.com → My Apps → edit your app → add the "Rating" product, then re-save your credentials in Settings → UPS API.'
      )
    }

    throw new Error(firstMsg || 'UPS Rating API request failed.')
  }

  const rated = (data as {
    RateResponse?: {
      RatedShipment?: {
        TotalCharges?:          { MonetaryValue?: string; CurrencyCode?: string }
        NegotiatedRateCharges?: { TotalCharge?: { MonetaryValue?: string; CurrencyCode?: string } }
      }
    }
  })?.RateResponse?.RatedShipment

  const publishedRate  = rated?.TotalCharges?.MonetaryValue ?? ''
  const currency       = rated?.TotalCharges?.CurrencyCode ?? 'USD'
  const negotiatedRate = rated?.NegotiatedRateCharges?.TotalCharge?.MonetaryValue ?? null

  if (!publishedRate) throw new Error('UPS returned a rate response but no charge was found.')

  const serviceLabel = UPS_SERVICES.find(s => s.code === req.serviceCode)?.label ?? req.serviceCode

  return { publishedRate, negotiatedRate, currency, serviceCode: req.serviceCode, serviceLabel }
}

// ─── UPS Direct Rate Shopping (all services in one call) ──────────────────────

export interface UpsDirectRate {
  serviceName:    string
  serviceCode:    string
  shipmentCost:   number   // published rate
  negotiatedCost: number | null  // account-level rate (if available)
  currency:       string
  businessDaysInTransit: number | null // estimated transit (when time-in-transit requested)
}

const UPS_SHOPTIT_URL = 'https://onlinetools.ups.com/api/rating/v1/Shoptimeintransit'

/**
 * Fetch rates for ALL available UPS services in a single call (RequestOption: 'Shop').
 * Used for BackMarket / non-Amazon orders to rate-shop UPS Direct.
 */
export async function getUpsDirectRates(params: {
  fromAddress:   { line1: string; line2?: string; city: string; state: string; postal: string; country?: string }
  toAddress:     { line1: string; line2?: string; city: string; state: string; postal: string; country?: string }
  weight:        { value: number; unit: 'LBS' | 'OZS' }
  dimensions?:   { length: number; width: number; height: number; unit?: 'IN' | 'CM' }
  confirmation?: 'none' | 'delivery' | 'signature' | 'adult_signature'
  includeTimeInTransit?: boolean // request UPS estimated business days in transit
}, upsCredentialId?: string): Promise<UpsDirectRate[]> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const { accountNumber } = creds
  if (!accountNumber) {
    throw new Error('UPS Account Number is not configured. Add it in Settings → UPS API.')
  }

  const token = await getUPSToken(creds)

  const fromLine1 = sanitizeAddressLine(params.fromAddress.line1)
  const fromLines = [fromLine1]
  if (params.fromAddress.line2?.trim()) fromLines.push(sanitizeAddressLine(params.fromAddress.line2))

  const toLine1 = sanitizeAddressLine(params.toAddress.line1)
  const toLines = [toLine1]
  if (params.toAddress.line2?.trim()) toLines.push(sanitizeAddressLine(params.toAddress.line2))

  const tnt = !!params.includeTimeInTransit
  const body = {
    RateRequest: {
      Request: {
        RequestOption: tnt ? 'Shoptimeintransit' : 'Shop',  // Shop = all services; Shoptimeintransit adds transit days
        TransactionReference: { CustomerContext: 'ups-direct-rate-shop' },
      },
      Shipment: {
        ...(tnt ? { DeliveryTimeInformation: { PackageBillType: '03' } } : {}), // 03 = Non-Document (required for time-in-transit)
        Shipper: {
          Name:          RETURN_ADDRESS.name,
          ShipperNumber: accountNumber,
          Address: {
            AddressLine:       fromLines,
            City:              sanitizeAddressLine(params.fromAddress.city),
            StateProvinceCode: params.fromAddress.state?.trim().slice(0, 2),
            PostalCode:        params.fromAddress.postal?.trim().replace(/[^0-9-]/g, '').slice(0, 10),
            CountryCode:       params.fromAddress.country?.trim() || 'US',
          },
        },
        ShipTo: {
          Name: 'Customer',
          Address: {
            AddressLine:       toLines,
            City:              sanitizeAddressLine(params.toAddress.city),
            StateProvinceCode: params.toAddress.state?.trim().slice(0, 2),
            PostalCode:        params.toAddress.postal?.trim().replace(/[^0-9-]/g, '').slice(0, 10),
            CountryCode:       params.toAddress.country?.trim() || 'US',
          },
        },
        Package: [
          {
            PackagingType: { Code: '02' },
            ...(params.dimensions && params.dimensions.length && params.dimensions.width && params.dimensions.height ? {
              Dimensions: {
                UnitOfMeasurement: { Code: params.dimensions.unit ?? 'IN' },
                Length: String(params.dimensions.length),
                Width:  String(params.dimensions.width),
                Height: String(params.dimensions.height),
              },
            } : {}),
            PackageWeight: {
              UnitOfMeasurement: { Code: params.weight.unit },
              Weight: String(params.weight.value),
            },
            ...Object.keys(upsDeliveryConfirmation(params.confirmation)).length > 0
              ? { PackageServiceOptions: upsDeliveryConfirmation(params.confirmation) }
              : {},
          },
        ],
        ShipmentRatingOptions: { NegotiatedRatesIndicator: 'X' },
      },
    },
  }

  let data: unknown
  try {
    const res = await axios.post(tnt ? UPS_SHOPTIT_URL : UPS_SHOP_URL, body, {
      headers: {
        Authorization:  `Bearer ${token}`,
        transId:        `ups-direct-shop-${Date.now()}`,
        transactionSrc: 'RefundAuditor',
        'Content-Type': 'application/json',
      },
    })
    data = res.data
  } catch (e: unknown) {
    const axiosErr  = e as { response?: { status?: number; data?: { response?: { errors?: { code?: string; message?: string }[] } } } }
    const upsErrors = axiosErr?.response?.data?.response?.errors ?? []
    const firstMsg  = upsErrors[0]?.message ?? ''
    const firstCode = upsErrors[0]?.code ?? ''

    if (firstCode === '250003' || /invalid auth/i.test(firstMsg) || axiosErr?.response?.status === 401) {
      throw new Error(
        'UPS returned "Invalid Authentication Information". ' +
        'Your UPS developer app likely does not have the Rating API product enabled. ' +
        'Go to developer.ups.com → My Apps → edit your app → add the "Rating" product, then re-save your credentials in Settings → UPS API.'
      )
    }

    throw new Error(firstMsg || 'UPS Rating API request failed.')
  }

  interface RatedShipment {
    Service?: { Code?: string }
    TotalCharges?: { MonetaryValue?: string; CurrencyCode?: string }
    NegotiatedRateCharges?: { TotalCharge?: { MonetaryValue?: string; CurrencyCode?: string } }
    GuaranteedDelivery?: { BusinessDaysInTransit?: string; DeliveryByTime?: string }
    TimeInTransit?: { ServiceSummary?: { EstimatedArrival?: { BusinessDaysInTransit?: string } } }
  }

  const ratedShipments = (data as {
    RateResponse?: { RatedShipment?: RatedShipment | RatedShipment[] }
  })?.RateResponse?.RatedShipment

  if (!ratedShipments) return []

  const shipments: RatedShipment[] = Array.isArray(ratedShipments) ? ratedShipments : [ratedShipments]

  return shipments
    .filter(s => s.Service?.Code && s.TotalCharges?.MonetaryValue)
    .map(s => {
      const serviceCode = s.Service!.Code!
      const serviceName = UPS_SERVICES.find(svc => svc.code === serviceCode)?.label ?? `UPS Service ${serviceCode}`
      const published   = parseFloat(s.TotalCharges!.MonetaryValue!)
      const negotiated  = s.NegotiatedRateCharges?.TotalCharge?.MonetaryValue
        ? parseFloat(s.NegotiatedRateCharges.TotalCharge.MonetaryValue)
        : null

      const bdt = s.GuaranteedDelivery?.BusinessDaysInTransit ?? s.TimeInTransit?.ServiceSummary?.EstimatedArrival?.BusinessDaysInTransit
      const businessDaysInTransit = bdt != null && bdt !== '' ? parseInt(bdt, 10) : null

      return {
        serviceName,
        serviceCode,
        shipmentCost:   published,
        negotiatedCost: negotiated,
        currency:       s.TotalCharges!.CurrencyCode ?? 'USD',
        businessDaysInTransit: Number.isNaN(businessDaysInTransit as number) ? null : businessDaysInTransit,
      }
    })
    .sort((a, b) => (a.negotiatedCost ?? a.shipmentCost) - (b.negotiatedCost ?? b.shipmentCost))
}

// ─── Void a Return Label ──────────────────────────────────────────────────────

const UPS_VOID_URL = 'https://onlinetools.ups.com/api/shipments/v1/void/cancel'

/**
 * Void a UPS shipment by its ShipmentIdentificationNumber.
 * UPS allows voiding within a short window before the carrier picks up.
 * Throws a descriptive error if the shipment cannot be voided.
 */
export async function voidReturnLabel(shipmentId: string, upsCredentialId?: string): Promise<void> {
  const creds = upsCredentialId ? await getUPSCredentialsById(upsCredentialId) : await getUPSCredentials()
  const token = await getUPSToken(creds)

  try {
    await axios.delete(`${UPS_VOID_URL}/${encodeURIComponent(shipmentId)}`, {
      headers: {
        Authorization:  `Bearer ${token}`,
        transId:        `void-${Date.now()}`,
        transactionSrc: 'RefundAuditor',
      },
    })
  } catch (e: unknown) {
    const axiosErr  = e as { response?: { status?: number; data?: unknown } }
    const resData   = axiosErr?.response?.data as Record<string, unknown> | undefined
    const errors    = (resData?.response as { errors?: { code?: string; message?: string }[] })?.errors ?? []
    const firstErr  = errors[0]
    if (firstErr?.message) {
      const code = firstErr.code ? ` [${firstErr.code}]` : ''
      throw new Error(`UPS${code}: ${firstErr.message}`)
    }
    throw new Error(`UPS void failed (HTTP ${axiosErr?.response?.status ?? 'unknown'}).`)
  }
}
