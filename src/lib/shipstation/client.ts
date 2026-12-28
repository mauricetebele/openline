import WebSocket from 'ws'

const BASE = 'https://ssapi.shipstation.com'

export interface SSCarrier {
  name: string
  code: string
  accountNumber: string | null
  requiresFundedAccount: boolean
  balance: number
  nickname: string | null
  primary: boolean
}

export interface SSRate {
  serviceName: string
  serviceCode: string
  carrierCode: string
  carrierName?: string   // populated by rate-shop endpoint
  shipmentCost: number
  otherCost: number
  transitDays: number | null
  deliveryDate: string | null
  rate_id?: string       // V2 rate ID — present for Amazon Buy Shipping rates
}

export interface SSAddress {
  name: string
  company?: string | null
  street1: string
  street2?: string | null
  city: string
  state: string
  postalCode: string
  country: string
  phone?: string | null
  residential?: boolean
}

export interface SSWeight { value: number; units: 'ounces' | 'grams' | 'pounds' | 'kilograms' }
export interface SSDimensions { units: 'inches' | 'centimeters'; length: number; width: number; height: number }

export interface SSRatesPayload {
  carrierCode: string
  serviceCode?: string
  packageCode?: string
  warehouseId?: number
  orderId?: number
  fromPostalCode?: string  // optional when warehouseId provided
  fromCity?: string
  fromState?: string
  toState?: string         // optional when orderId provided (ShipStation reads from order)
  toCountry?: string
  toPostalCode?: string
  toCity?: string
  weight: SSWeight
  dimensions?: SSDimensions
  confirmation?: 'none' | 'delivery' | 'signature' | 'adult_signature'
  residential?: boolean
  // Amazon Buy Shipping fields (per ShipStation support guidance)
  orderSourceCode?: string
  items?: {
    externalOrderId: string
    externalOrderItemId: string
    name?: string
    quantity?: number
  }[]
}

export interface SSLabelPayload {
  carrierCode: string
  serviceCode: string
  packageCode?: string
  confirmation?: 'none' | 'delivery' | 'signature' | 'adult_signature'
  shipDate: string      // YYYY-MM-DD
  weight: SSWeight
  dimensions: SSDimensions
  shipFrom: SSAddress
  shipTo: SSAddress
  orderNumber?: string
  testLabel?: boolean
  insuranceOptions?: { provider: string; insureShipment: boolean; insuredValue: number }
}

/** Used by POST /orders/createlabelfororder — creates a label tied to an existing SS order */
export interface SSLabelForOrderPayload {
  orderId: number
  carrierCode: string
  serviceCode: string
  packageCode?: string
  confirmation?: 'none' | 'delivery' | 'signature' | 'adult_signature'
  shipDate: string
  weight: SSWeight
  dimensions?: SSDimensions
  testLabel?: boolean
}

export interface SSLabel {
  shipmentId: string | number
  trackingNumber: string
  labelData: string        // base64 PDF
  labelResolution: string
  labelFormat: string
  shipmentCost?: number
  insuranceCost?: number
}

/** Minimal shape returned by GET /orders */
export interface SSOrder {
  orderId: number
  orderNumber: string
  orderStatus: string
  shipByDate?: string | null
  shipTo: SSAddress
  /** Amazon buyer-relay address (…@marketplace.amazon.com) for Amazon orders. */
  customerEmail?: string | null
}

/** Minimal shape returned by GET /shipments (each = a purchased label) */
export interface SSShipment {
  shipmentId: number
  orderId: number | null
  orderNumber: string | null
  createDate: string
  shipDate: string | null
  trackingNumber: string | null
  carrierCode: string | null
  serviceCode: string | null
  shipmentCost: number | null
  voided: boolean
  voidDate: string | null
}

export interface SSCarrierService {
  carrierCode: string
  code: string
  name: string
  domestic: boolean
  international: boolean
}

export interface SSWarehouse {
  warehouseId: number
  warehouseName: string
  originAddress: SSAddress
  returnAddress: SSAddress
  isDefault: boolean
}

/** Minimal shape returned by GET /stores */
export interface SSStore {
  storeId: number
  storeName: string
  marketplaceName?: string | null
  active?: boolean
  refreshStatus?: string | null      // e.g. 'Refreshing' | 'Ok' | 'Error' (as documented by ShipStation)
  refreshStatusId?: number | null
  lastRefreshAttempt?: string | null
  refreshDate?: string | null
}

/** Shape returned by GET /stores/getrefreshstatus */
export interface SSStoreRefreshStatus {
  storeId: number
  refreshStatusId?: number | null
  refreshStatus?: string | null
  lastRefreshAttempt?: string | null
  refreshDate?: string | null
}

// ─── V2 API (ShipEngine-based) ───────────────────────────────────────────────

export interface V2Address {
  name?: string
  company_name?: string
  phone?: string
  address_line1: string
  address_line2?: string
  address_line3?: string
  city_locality: string
  state_province: string
  postal_code: string
  country_code: string
  address_residential_indicator?: 'unknown' | 'yes' | 'no'
}

export interface V2Carrier {
  carrier_id: string | number   // ShipStation V2 returns numeric IDs
  carrier_code: string
  nickname: string
  friendly_name: string
  account_number?: string
  balance?: number
  primary: boolean
}

export interface V2Rate {
  rate_id: string
  rate_type: string
  carrier_id: string
  carrier_code: string
  service_code: string
  service_type: string
  carrier_friendly_name?: string
  shipping_amount: { amount: number; currency: string }
  insurance_amount?: { amount: number; currency: string }
  other_amount: { amount: number; currency: string }
  estimated_delivery_date?: string | null
  carrier_delivery_days?: number | null
  package_type?: string | null
  validation_status: string
  warning_messages?: string[]
  error_messages?: string[]
}

export interface V2RatesRequest {
  rate_options: { carrier_ids?: string[] }
  shipment: {
    ship_date?: string            // YYYY-MM-DD, e.g. '2026-03-10'
    warehouse_id?: string         // Use instead of ship_from to get full carrier coverage (e.g. UPS via Amazon Buy Shipping)
    ship_to: V2Address
    ship_from?: V2Address
    insurance_provider?: 'parcelguard' | 'carrier' | 'none'
    confirmation?: 'none' | 'delivery' | 'signature' | 'adult_signature'
    packages: {
      weight: { value: number; unit: 'ounce' | 'pound' | 'gram' | 'kilogram' }
      dimensions?: { length: number; width: number; height: number; unit: 'inch' | 'centimeter' }
      insured_value?: { amount: number; currency: string }
    }[]
    order_source_code?: string
    items?: {
      name?: string
      quantity?: number
      external_order_id: string
      external_order_item_id: string
    }[]
  }
}

// ─── Internal V3 API (ship{N}.shipstation.com) ────────────────────────────────

export interface SSBrowseRatesPayload {
  fulfillmentPlanId: string
  shipFromId: string
  weight: { unit: string; value: number }
  dimensions: { length: number; width: number; height: number; unit: string }
  packageTypeId: string
  confirmationType: string
  shipToCityOrSuburb: string
  shipToCountryCode: string
  shipToPostalCode: string
  isResidential: boolean
  packages: {
    packageTypeId: string
    description: null
    weight: { value: number; unit: string }
    dimensions: { length: number; width: number; height: number; unit: string }
    insuredValue: { value: number; code: string }
    contentDescription: null
    packageId: string
    isCustom: boolean
  }[]
}

export class ShipStationClient {
  private auth: string
  private apiKey: string   // V1 key (used for ssapi.shipstation.com Basic auth)
  private v2ApiKey: string  // ShipEngine/V2 key (used for api.shipstation.com API-Key header)
  // Optional absolute epoch-ms deadline (opt-in via setDeadline). When set, a
  // request is aborted at the deadline and a 429 back-off that would cross it
  // throws instead of sleeping. Unset (the default) = previous behaviour.
  private deadlineMs?: number

  constructor(apiKey: string, apiSecret: string, v2ApiKey?: string | null) {
    this.apiKey   = apiKey
    this.v2ApiKey = v2ApiKey?.trim() || apiKey  // fall back to V1 key if not provided
    this.auth     = 'Basic ' + Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')
  }

  /** Bound every later request (and 429 wait) by an absolute deadline; undefined clears it. */
  setDeadline(deadlineMs?: number): this {
    this.deadlineMs = deadlineMs
    return this
  }

  private async request<T>(method: string, path: string, body?: unknown, retries = 5): Promise<T> {
    if (this.deadlineMs !== undefined && Date.now() >= this.deadlineMs) {
      throw new Error('ShipStation request skipped: deadline reached')
    }
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: this.auth,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      ...(this.deadlineMs !== undefined ? { signal: AbortSignal.timeout(Math.max(1_000, this.deadlineMs - Date.now())) } : {}),
    })
    if (res.status === 429 && retries > 0) {
      // ShipStation rate limit resets every 40-60s; Retry-After header gives seconds to wait
      const retryAfterRaw = res.headers.get('Retry-After')
      const retryAfter = retryAfterRaw ? Math.max(parseInt(retryAfterRaw, 10), 5) : 30
      if (this.deadlineMs !== undefined && Date.now() + retryAfter * 1000 >= this.deadlineMs) {
        throw new Error(`ShipStation rate limited (429); waiting ${retryAfter}s would pass the deadline`)
      }
      console.log(`[ShipStation] 429 rate limited — waiting ${retryAfter}s (retries left: ${retries - 1})`)
      await new Promise(r => setTimeout(r, retryAfter * 1000))
      return this.request(method, path, body, retries - 1)
    }
    if (!res.ok) {
      let msg = `ShipStation ${res.status}`
      try {
        const json = await res.json()
        // Log full response so we can see all nested exception details
        console.log('[ShipStation error]', method, path, 'status=%d', res.status, JSON.stringify(json, null, 2))
        // Walk the full InnerException chain for the deepest message
        let node = json
        while (node?.InnerException) node = node.InnerException
        const deepest = node?.ExceptionMessage ?? node?.Message
        msg = deepest ?? json.ExceptionMessage ?? json.Message ?? msg
        // Field-level validation detail (ShipStation returns ModelState / errors).
        const ms = json.ModelState ?? json.modelState ?? json.errors
        if (ms && typeof ms === 'object') {
          const details = Object.entries(ms as Record<string, unknown>)
            .flatMap(([k, v]) => Array.isArray(v) ? v.map(x => `${k}: ${x}`) : [`${k}: ${String(v)}`])
            .slice(0, 6)
          if (details.length) msg += ` — ${details.join('; ')}`
        }
      } catch { /* ignore */ }
      throw new Error(msg)
    }
    return res.json() as Promise<T>
  }

  getCarriers(): Promise<SSCarrier[]> {
    return this.request<SSCarrier[]>('GET', '/carriers')
  }

  getRates(payload: SSRatesPayload): Promise<SSRate[]> {
    return this.request<SSRate[]>('POST', '/shipments/getrates', payload)
  }

  createLabel(payload: SSLabelPayload): Promise<SSLabel> {
    return this.request<SSLabel>('POST', '/shipments/createlabel', payload)
  }

  createLabelForOrder(payload: SSLabelForOrderPayload): Promise<SSLabel> {
    return this.request<SSLabel>('POST', '/orders/createlabelfororder', payload)
  }

  /**
   * Find a ShipStation order by its orderNumber (= Amazon Order ID).
   * Returns the first match or null if not found.
   */
  async findOrderByNumber(orderNumber: string): Promise<SSOrder | null> {
    const resp = await this.request<{ orders: SSOrder[] }>(
      'GET',
      `/orders?orderNumber=${encodeURIComponent(orderNumber)}`,
    )
    return resp.orders?.[0] ?? null
  }

  /**
   * Find the ship-to address from a purchased SHIPMENT for an order number.
   * A shipment (the bought label) retains the address it printed even when the
   * order record's buyer PII has been scrubbed. Prefers a non-voided shipment.
   */
  async findShipmentAddressByOrderNumber(orderNumber: string): Promise<SSAddress | null> {
    const resp = await this.request<{ shipments: Array<{ shipTo?: SSAddress; voided?: boolean }> }>(
      'GET',
      `/shipments?orderNumber=${encodeURIComponent(orderNumber)}&pageSize=50`,
    )
    const list = resp.shipments ?? []
    const pick = list.find(s => !s.voided && s.shipTo?.street1) ?? list.find(s => s.shipTo?.street1)
    return pick?.shipTo ?? null
  }

  /**
   * List orders from ShipStation with pagination.
   * Returns all orders matching the given date filter.
   * ShipStation V1 allows 40 req/min — pageSize 500 minimizes calls.
   */
  async listOrders(opts?: { modifyDateStart?: string; pageSize?: number; stopBeforeMs?: number }): Promise<SSOrder[]> {
    const allOrders: SSOrder[] = []
    const pageSize = opts?.pageSize ?? 500
    let page = 1

    // eslint-disable-next-line no-constant-condition
    while (true) {
      // stopBeforeMs: return what we have instead of starting a page we can't finish.
      if (opts?.stopBeforeMs !== undefined && page > 1 && Date.now() >= opts.stopBeforeMs) {
        console.log(`[ShipStation] listOrders stopped at page ${page} (time budget); returning ${allOrders.length} orders`)
        break
      }
      let path = `/orders?page=${page}&pageSize=${pageSize}&sortBy=ModifyDate&sortDir=DESC`
      if (opts?.modifyDateStart) path += `&modifyDateStart=${encodeURIComponent(opts.modifyDateStart)}`

      const resp = await this.request<{ orders: SSOrder[]; total: number; page: number; pages: number }>(
        'GET',
        path,
      )
      if (resp.orders?.length) allOrders.push(...resp.orders)
      if (page >= resp.pages) break
      page++
      // 40 req/min — 1.5s between pages keeps us well under
      await new Promise(r => setTimeout(r, 1500))
    }

    return allOrders
  }

  /**
   * List purchased shipments (= labels) from ShipStation with pagination.
   * Each shipment is a bought label; `voided` marks refunded/cancelled ones.
   * Used to reconcile ShipStation's paid labels against our saved OrderLabels.
   */
  async listShipments(opts: { createDateStart: string; createDateEnd?: string; pageSize?: number }): Promise<SSShipment[]> {
    const all: SSShipment[] = []
    const pageSize = opts.pageSize ?? 500
    let page = 1

    // eslint-disable-next-line no-constant-condition
    while (true) {
      let path = `/shipments?page=${page}&pageSize=${pageSize}&sortBy=CreateDate&sortDir=DESC&createDateStart=${encodeURIComponent(opts.createDateStart)}`
      if (opts.createDateEnd) path += `&createDateEnd=${encodeURIComponent(opts.createDateEnd)}`

      const resp = await this.request<{ shipments: SSShipment[]; total: number; page: number; pages: number }>('GET', path)
      if (resp.shipments?.length) all.push(...resp.shipments)
      if (!resp.pages || page >= resp.pages) break
      page++
      await new Promise(r => setTimeout(r, 1500)) // 40 req/min cap
    }

    return all
  }

  /**
   * POST /stores/refreshstore with no storeId → ShipStation refreshes ALL
   * refreshable stores on the account. Single retry on 429 so a UI-triggered
   * call can't hang for minutes behind the rate limiter.
   */
  refreshAllStores(): Promise<{ success: string | boolean; message: string }> {
    return this.request('POST', '/stores/refreshstore', {}, 1)
  }

  /** GET /stores — V1 store list incl. refreshStatus / refreshDate. */
  listStores(): Promise<SSStore[]> {
    return this.request<SSStore[]>('GET', '/stores?showInactive=false', undefined, 1)
  }

  /** GET /stores/getrefreshstatus?storeId= — per-store refresh status. */
  getStoreRefreshStatus(storeId: number): Promise<SSStoreRefreshStatus> {
    return this.request<SSStoreRefreshStatus>('GET', `/stores/getrefreshstatus?storeId=${encodeURIComponent(String(storeId))}`, undefined, 1)
  }

  getWarehouses(): Promise<SSWarehouse[]> {
    return this.request<SSWarehouse[]>('GET', '/warehouses')
  }

  /** V2 warehouse listing — used when only V2 credentials are available */
  async getV2Warehouses(): Promise<SSWarehouse[]> {
    const res = await fetch('https://api.shipstation.com/v2/warehouses', {
      headers: { 'API-Key': this.v2ApiKey, Accept: 'application/json' },
    })
    const json = await res.json()
    if (!res.ok) {
      throw new Error(`V2 warehouses: ${json.message ?? json.title ?? `HTTP ${res.status}`}`)
    }
    // Map V2 warehouse shape to V1 SSWarehouse shape
    const warehouses = (json.warehouses ?? []) as {
      warehouse_id: string; name: string; is_default?: boolean
      origin_address?: Record<string, string>; return_address?: Record<string, string>
    }[]
    return warehouses.map(w => {
      const oa = w.origin_address ?? {}
      const ra = w.return_address ?? {}
      const mapAddr = (a: Record<string, string>): SSAddress => ({
        name: a.name || '', street1: a.address_line1 || '', street2: a.address_line2 || null,
        city: a.city_locality || '', state: a.state_province || '',
        postalCode: a.postal_code || '', country: a.country_code || 'US',
        phone: a.phone || null,
      })
      return {
        warehouseId: parseInt(w.warehouse_id, 10) || 0,
        warehouseName: w.name,
        isDefault: w.is_default ?? false,
        originAddress: mapAddr(oa),
        returnAddress: mapAddr(ra),
      }
    })
  }

  /** Returns true if this client has valid V1 Basic auth credentials */
  get hasV1Auth(): boolean {
    return this.auth !== 'Basic ' + Buffer.from(`${this.apiKey}:`).toString('base64')
  }

  getCarrierServices(carrierCode: string): Promise<SSCarrierService[]> {
    return this.request<SSCarrierService[]>('GET', `/carriers/listservices?carrierCode=${encodeURIComponent(carrierCode)}`)
  }

  getCarrierPackages(carrierCode: string): Promise<{ carrierCode: string; code: string; name: string; domestic: boolean; international: boolean }[]> {
    return this.request('GET', `/carriers/listpackages?carrierCode=${encodeURIComponent(carrierCode)}`)
  }

  // ─── ShipStation V2 API (ShipEngine-based) ───────────────────────────────
  // Per ShipStation support: carrier_name "amazon_shipping", order_source_code
  // "amazon", items[] with external_order_id + external_order_item_id.
  // ship_to must match Amazon Seller Central address (required for validation;
  // Amazon uses its own copy for the actual rating).

  /** GET https://api.shipstation.com/v2/carriers */
  async getV2Carriers(): Promise<{ carriers: V2Carrier[] }> {
    const res = await fetch('https://api.shipstation.com/v2/carriers', {
      headers: { 'API-Key': this.v2ApiKey, Accept: 'application/json' },
    })
    const json = await res.json()
    console.log('[getV2Carriers] status=%d carriers=%d', res.status, (json.carriers ?? []).length)
    if (!res.ok) {
      const msg = json.message ?? json.title ?? `HTTP ${res.status}`
      console.log('[getV2Carriers] error body:', JSON.stringify(json))
      throw new Error(`V2 carriers: ${msg}`)
    }
    return json as { carriers: V2Carrier[] }
  }

  /** POST https://api.shipstation.com/v2/rates */
  async getRatesV2(payload: V2RatesRequest): Promise<{ rate_response: { rates: V2Rate[]; invalid_rates?: V2Rate[] } }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)
    const res = await fetch('https://api.shipstation.com/v2/rates', {
      method: 'POST',
      headers: { 'API-Key': this.v2ApiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer))
    const json = await res.json()
    // Avoid pretty-printing the full rate response on every call — this runs in
    // the concurrent bulk rate-shop hot path. Log a compact summary instead.
    console.log('[getRatesV2] status=%d rates=%d invalid=%d', res.status,
      (json?.rate_response?.rates ?? []).length, (json?.rate_response?.invalid_rates ?? []).length)
    if (!res.ok) {
      const firstErr = (json.errors as { message: string }[] | undefined)?.[0]?.message
      throw new Error(firstErr ?? json.message ?? json.title ?? `HTTP ${res.status}`)
    }
    return json as { rate_response: { rates: V2Rate[]; invalid_rates?: V2Rate[] } }
  }

  /**
   * POST https://api.shipstation.com/v2/labels/rates/{rate_id}
   * Purchases a label from a previously obtained V2 rate ID.
   * Returns a shape compatible with SSLabel (trackingNumber + base64 labelData).
   */
  async createLabelV2FromRate(
    rateId: string,
    opts?: { testLabel?: boolean; shipDate?: string | null },
  ): Promise<SSLabel> {
    const res = await fetch(`https://api.shipstation.com/v2/labels/rates/${encodeURIComponent(rateId)}`, {
      method: 'POST',
      headers: { 'API-Key': this.v2ApiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        validate_address:    'no_validation',
        label_layout:        '4x6',
        label_format:        'pdf',
        label_download_type: 'url',
        test_label:          opts?.testLabel ?? false,
        ...(opts?.shipDate ? { ship_date: opts.shipDate } : {}),
      }),
    })
    const json = await res.json()
    console.log('[createLabelV2FromRate] rateId=%s status=%d body=%s', rateId, res.status, JSON.stringify(json, null, 2))
    if (!res.ok) {
      const firstErr = (json.errors as { message: string }[] | undefined)?.[0]?.message
      throw new Error(firstErr ?? json.message ?? json.title ?? `HTTP ${res.status}`)
    }

    // Resolve label data: try inline base64 first, then fetch the URL
    let labelData: string = json.label_data ?? ''
    if (!labelData) {
      const pdfUrl: string = json.label_download?.href ?? json.label_download?.pdf ?? ''
      if (pdfUrl) {
        console.log('[createLabelV2FromRate] fetching label PDF from URL:', pdfUrl)
        // label_download URLs are pre-signed — do not send auth headers
        const pdfRes = await fetch(pdfUrl)
        if (pdfRes.ok) {
          const contentType = pdfRes.headers.get('content-type') ?? ''
          const buf = await pdfRes.arrayBuffer()
          // Guard: if the response is XML/HTML instead of PDF, the URL may have expired
          if (contentType.includes('xml') || contentType.includes('html')) {
            console.error('[createLabelV2FromRate] label URL returned %s instead of PDF', contentType)
          } else {
            labelData = Buffer.from(buf).toString('base64')
          }
        } else {
          console.error('[createLabelV2FromRate] failed to fetch PDF URL status=%d', pdfRes.status)
        }
      }
    }

    if (!labelData) {
      throw new Error('Label was purchased but PDF data could not be retrieved. Tracking: ' + (json.tracking_number ?? 'unknown'))
    }

    return {
      shipmentId:     json.label_id ?? json.shipment_id ?? 0,
      trackingNumber: json.tracking_number ?? '',
      labelData,
      labelResolution: '300',
      labelFormat:    'pdf',
      shipmentCost:   json.shipment_cost?.amount,
    }
  }

  /**
   * GET https://api.shipstation.com/v2/labels/{label_id}
   * Re-fetches a V2 label's PDF data by its label ID (e.g. "se-137432208").
   */
  async getLabelV2(labelId: string): Promise<string> {
    const res = await fetch(`https://api.shipstation.com/v2/labels/${encodeURIComponent(labelId)}`, {
      headers: { 'API-Key': this.v2ApiKey, Accept: 'application/json' },
    })
    const json = await res.json()
    if (!res.ok) {
      throw new Error(json.errors?.[0]?.message ?? json.message ?? `HTTP ${res.status}`)
    }

    // Try inline data first, then download URL
    if (json.label_data) return json.label_data
    const pdfUrl: string = json.label_download?.href ?? json.label_download?.pdf ?? ''
    if (!pdfUrl) throw new Error('No label download URL returned')

    const pdfRes = await fetch(pdfUrl)
    if (!pdfRes.ok) throw new Error(`Failed to fetch label PDF: HTTP ${pdfRes.status}`)

    const contentType = pdfRes.headers.get('content-type') ?? ''
    if (contentType.includes('xml') || contentType.includes('html')) {
      throw new Error('Label URL returned non-PDF content (' + contentType + ')')
    }
    const buf = await pdfRes.arrayBuffer()
    return Buffer.from(buf).toString('base64')
  }

  /**
   * GET /shipments?trackingNumber=xxx
   * Looks up a shipment by tracking number and returns the first match.
   */
  async findShipmentByTracking(trackingNumber: string): Promise<{ shipmentId: string | number } | null> {
    const resp = await this.request<{ shipments: { shipmentId: string | number }[] }>(
      'GET',
      `/shipments?trackingNumber=${encodeURIComponent(trackingNumber)}`,
    )
    return resp.shipments?.[0] ?? null
  }

  /**
   * Voids a purchased label.
   * V2 labels (IDs starting with "se-") use PUT /v2/labels/{id}/void.
   * V1 labels use POST /shipments/voidlabel.
   */
  async voidLabel(shipmentId: string | number): Promise<{ approved: boolean; message: string }> {
    const id = String(shipmentId)

    // V2 label — use ShipEngine-based endpoint
    if (id.startsWith('se-')) {
      const result = await this.voidLabelV2(id)
      // If not found, the stored ID may be a shipment_id rather than label_id (legacy).
      // Look up the shipment to get the actual label_id.
      if (!result.approved && /not found/i.test(result.message)) {
        console.log('[voidLabel] label_id %s not found — looking up shipment for label_id…', id)
        const labelId = await this.getLabelIdFromShipment(id)
        if (labelId && labelId !== id) {
          console.log('[voidLabel] found label_id=%s from shipment=%s', labelId, id)
          return this.voidLabelV2(labelId)
        }
      }
      return result
    }

    // V1 label — classic endpoint
    return this.request('POST', '/shipments/voidlabel', { shipmentId })
  }

  /** PUT /v2/labels/{label_id}/void */
  private async voidLabelV2(labelId: string): Promise<{ approved: boolean; message: string }> {
    const res = await fetch(`https://api.shipstation.com/v2/labels/${encodeURIComponent(labelId)}/void`, {
      method: 'PUT',
      headers: { 'API-Key': this.v2ApiKey, Accept: 'application/json' },
    })
    const json = await res.json()
    console.log('[voidLabelV2] labelId=%s status=%d body=%s', labelId, res.status, JSON.stringify(json))
    if (!res.ok) {
      const errMsg = (json.errors as { message: string }[] | undefined)?.[0]?.message
        ?? json.message ?? json.title ?? `HTTP ${res.status}`
      return { approved: false, message: errMsg }
    }
    return { approved: json.voided ?? true, message: json.message ?? 'Label voided' }
  }

  /** GET /v2/shipments/{shipment_id} → extract label_id from the response */
  private async getLabelIdFromShipment(shipmentId: string): Promise<string | null> {
    try {
      const res = await fetch(`https://api.shipstation.com/v2/shipments/${encodeURIComponent(shipmentId)}`, {
        headers: { 'API-Key': this.v2ApiKey, Accept: 'application/json' },
      })
      if (!res.ok) return null
      const json = await res.json()
      return (json.label_id as string) ?? null
    } catch {
      return null
    }
  }

  /** Quick connectivity test */
  async testConnection(): Promise<void> {
    await this.getCarriers()
  }

  /**
   * POST https://ship{partition}.shipstation.com/api/rate/browse
   * ShipStation delivers rate results asynchronously via Pusher WebSocket.
   * Flow: connect Pusher → auth presence channel → subscribe → POST browse → await rate-browser event.
   */
  async browseRates(
    bearerJwt: string,
    partition: number,
    sellerId: string,
    userId: string,
    payload: SSBrowseRatesPayload,
  ): Promise<unknown> {
    const PUSHER_KEY = '9d37aa3c7de87cc583ae'
    const PUSHER_URL = `wss://ws-mt1.pusher.com/app/${PUSHER_KEY}?protocol=7&client=js&version=8.3.0&flash=false`
    const baseInternal = `https://ship${partition}.shipstation.com`
    const authHeaders = {
      Authorization: `Bearer ${bearerJwt}`,
      Accept: 'application/json, text/plain, */*',
      'x-ss-sellerid': sellerId,
      'x-ss-userid': userId,
    }

    return new Promise((resolve, reject) => {
      let ws: WebSocket | null = null
      let timer: ReturnType<typeof setTimeout> | null = null
      let browsePosted = false
      let expectedGuid: string | null = null

      const cleanup = () => {
        if (timer) { clearTimeout(timer); timer = null }
        if (ws) { try { ws!.close() } catch {} ws = null }
      }
      const fail    = (msg: string) => { cleanup(); reject(new Error(msg)) }
      const succeed = (data: unknown) => { cleanup(); resolve(data) }

      timer = setTimeout(() => fail('Amazon Buy Shipping: no rates received via Pusher in 45s'), 45000)

      ws = new WebSocket(PUSHER_URL)

      ws.on('error', err => fail(`Pusher WebSocket error: ${err.message}`))

      ws.on('message', async (raw) => {
        let msg: { event: string; data: unknown; channel?: string }
        try { msg = JSON.parse(String(raw)) } catch { return }
        const { event } = msg

        // ── Connected: perform USER auth ──────────────────────────────────
        if (event === 'pusher:connection_established') {
          const connData = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data
          const socketId = (connData as { socket_id: string }).socket_id
          console.log('[Pusher] connected socket_id=%s', socketId)

          // Try multiple auth endpoints/approaches in order
          const authAttempts: { endpoint: string; body: Record<string, string> }[] = [
            { endpoint: '/api/pusher/auth',      body: { socket_id: socketId } },
            { endpoint: '/api/pusher/user-auth', body: { socket_id: socketId } },
            { endpoint: '/api/pusher/auth',      body: { socket_id: socketId, channel_name: `#user-${userId}` } },
          ]

          let authData: { auth: string; user_data?: string } | null = null
          for (const attempt of authAttempts) {
            try {
              const authRes = await fetch(`${baseInternal}${attempt.endpoint}`, {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${bearerJwt}`,
                  'Content-Type': 'application/x-www-form-urlencoded',
                  Accept: 'application/json',
                  Origin: baseInternal,
                },
                body: new URLSearchParams(attempt.body).toString(),
              })
              const text = await authRes.text()
              console.log('[Pusher] auth attempt %s body=%s status=%d response=%s',
                attempt.endpoint, JSON.stringify(attempt.body), authRes.status, text.slice(0, 200))
              if (authRes.ok) {
                authData = JSON.parse(text)
                break
              }
            } catch (err) {
              console.log('[Pusher] auth attempt %s error: %s', attempt.endpoint, err instanceof Error ? err.message : err)
            }
          }

          if (!authData) {
            return fail('Pusher user auth failed — all attempts returned 401. Check the session token in ShipStation Settings.')
          }

          console.log('[Pusher] user-auth ok — signing in')
          ws!.send(JSON.stringify({
            event: 'pusher:signin',
            data: { auth: authData.auth, user_data: authData.user_data ?? '' },
          }))

        // ── Signed in: fire the browse POST ──────────────────────────────
        } else if (event === 'pusher:signin_success') {
          console.log('[Pusher] signin_success — posting browse…')
          if (browsePosted) return
          browsePosted = true

          try {
            const browseRes = await fetch(`${baseInternal}/api/rate/browse`, {
              method: 'POST',
              headers: { ...authHeaders, 'Content-Type': 'application/json; charset=UTF-8' },
              body: JSON.stringify(payload),
            })
            if (browseRes.status === 401) {
              return fail('ShipStation session expired — please refresh your session token in ShipStation settings')
            }
            if (!browseRes.ok) {
              let errMsg = `Browse POST ${browseRes.status}`
              try { const j = await browseRes.json(); errMsg = (j.message ?? j.Message ?? j.error ?? errMsg) as string } catch {}
              return fail(errMsg)
            }
            const browseData = await browseRes.json() as { jobGuids?: string[] }
            expectedGuid = browseData?.jobGuids?.[0] ?? null
            console.log('[Pusher] browse posted, expectedGuid=%s', expectedGuid)
          } catch (err) {
            return fail(`Browse POST error: ${err instanceof Error ? err.message : String(err)}`)
          }

        // ── Rate results delivered via Pusher ─────────────────────────────
        } else if (event === 'rate-browser') {
          console.log('[Pusher] rate-browser event on channel=%s', msg.channel)
          let eventData: { messageGuid?: string; data?: unknown }
          try { eventData = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data as typeof eventData } catch { return }

          if (!expectedGuid || eventData.messageGuid === expectedGuid) {
            console.log('[Pusher] rates received, messageGuid=%s', eventData.messageGuid)
            succeed(eventData.data ?? eventData)
          } else {
            console.log('[Pusher] ignoring event guid=%s (expected %s)', eventData.messageGuid, expectedGuid)
          }

        } else if (event === 'pusher:error') {
          console.error('[Pusher] error event:', JSON.stringify(msg.data))
        }
      })
    })
  }
}
