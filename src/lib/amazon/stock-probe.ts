/**
 * EXPERIMENTAL — best-effort competitor stock probe for the ASIN Analyzer.
 *
 * Amazon's SP-API does NOT expose competitors' remaining units, so this reads
 * the public signal a shopper sees. It is OFF unless configured and is strictly
 * best-effort: Amazon blocks datacenter IPs, changes its markup often, and this
 * violates Amazon's ToS, so it will frequently return nothing. It exists only
 * because the account owner explicitly opted in for their own competitive research.
 *
 * Config (all via env; nothing runs without a cookie):
 *   AMAZON_SCRAPE_COOKIE      — a logged-in www.amazon.com buyer session cookie
 *                               header (Cookie: ...). Required; without it we no-op.
 *   AMAZON_SCRAPE_PROXY_URL   — optional http(s) proxy (strongly recommended;
 *                               Vercel IPs are blocked). e.g. http://user:pass@host:port
 *   AMAZON_SCRAPE_ALLOW_CART  — '1' to additionally use the add-to-cart quantity
 *                               probe for a precise count (manipulates the cart,
 *                               then cleans it up). Default: read-only AOD text only.
 *
 * Two mechanisms, least-invasive first:
 *   1. AOD (All Offers Display) page — read each offer's publicly-shown
 *      availability text ("Only 7 left in stock", "In stock", "Only N left …").
 *      Read-only, no cart. This is the default.
 *   2. Cart quantity probe (opt-in) — add a large quantity of an offer to the
 *      cart; Amazon caps it at the available stock; read the capped number; then
 *      remove the line. Precise but touches the real cart. Opt-in only.
 */
import axios, { AxiosInstance } from 'axios'

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export interface StockProbeConfig {
  cookie: string
  proxyUrl?: string | null
  allowCart: boolean
}

export function getStockProbeConfig(): StockProbeConfig | null {
  const cookie = process.env.AMAZON_SCRAPE_COOKIE
  if (!cookie) return null
  return {
    cookie,
    proxyUrl: process.env.AMAZON_SCRAPE_PROXY_URL || null,
    allowCart: process.env.AMAZON_SCRAPE_ALLOW_CART === '1',
  }
}

/** One probed offer: matched to a seller, with a best-effort units-left read. */
export interface OfferStock {
  sellerId: string | null
  sellerName: string | null
  offerListingId: string | null
  unitsLeft: number | null
  availabilityText: string | null
  source: 'aod-text' | 'cart-probe' | null
}

function makeClient(cfg: StockProbeConfig): AxiosInstance {
  let proxy: AxiosInstance['defaults']['proxy'] = false
  if (cfg.proxyUrl) {
    try {
      const u = new URL(cfg.proxyUrl)
      proxy = {
        host: u.hostname,
        port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
        protocol: u.protocol.replace(':', ''),
        ...(u.username ? { auth: { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } } : {}),
      }
    } catch { /* bad proxy URL — fall back to no proxy */ }
  }
  return axios.create({
    timeout: 20_000,
    proxy,
    maxRedirects: 3,
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cookie': cfg.cookie,
    },
    // Amazon returns 200 with a captcha page on block; treat 4xx as soft errors.
    validateStatus: () => true,
  })
}

/** Parse "Only 7 left in stock" → 7; other availability strings → null. */
function parseUnits(text: string | null): number | null {
  if (!text) return null
  const m = text.match(/only\s+(\d+)\s+left/i) || text.match(/(\d+)\s+left in stock/i)
  return m ? Number(m[1]) : null
}

/**
 * Fetch the AOD (All Offers Display) page for an ASIN and parse each offer's
 * seller, offer-listing id, and availability text. No cart interaction.
 */
async function fetchAodOffers(client: AxiosInstance, asin: string): Promise<OfferStock[]> {
  const url = `https://www.amazon.com/gp/product/ajax/ref=aod_page_1?asin=${asin}&pc=dp&experienceId=aodAjaxMain&pageno=1`
  const res = await client.get<string>(url)
  if (typeof res.data !== 'string') return []
  const html = res.data
  if (/captcha/i.test(html) && /api-services-support@amazon/i.test(html)) return [] // blocked

  const offers: OfferStock[] = []
  // Each offer is an #aod-offer block. Split on it and parse per block.
  const blocks = html.split(/id="aod-offer"|class="aod-information-block/).slice(1)
  for (const b of blocks) {
    const offerListingId =
      (b.match(/name="offeringID\.1"\s+value="([^"]+)"/i)?.[1]) ??
      (b.match(/data-aod-atc-action="[^"]*offerListingId=([^&"]+)/i)?.[1]) ?? null
    const sellerId = b.match(/seller=([A-Z0-9]{5,})/i)?.[1] ?? null
    const sellerName =
      b.match(/id="aod-offer-soldBy"[\s\S]*?>([^<]{2,})<\/a>/i)?.[1]?.trim() ??
      b.match(/aod-offer-soldBy[\s\S]*?class="[^"]*a-color-base[^"]*"[^>]*>([^<]{2,})</i)?.[1]?.trim() ?? null
    const availabilityText =
      b.match(/id="aod-offer-list-availability"[\s\S]*?>([^<]{2,})</i)?.[1]?.trim() ??
      b.match(/(Only\s+\d+\s+left[^<]*)</i)?.[1]?.trim() ?? null
    if (!offerListingId && !sellerId && !availabilityText) continue
    offers.push({
      sellerId, sellerName, offerListingId,
      unitsLeft: parseUnits(availabilityText),
      availabilityText,
      source: availabilityText ? 'aod-text' : null,
    })
  }
  return offers
}

/**
 * Opt-in precise probe: add `qty` of an offer to the cart; Amazon caps the line
 * at the available stock. Returns the capped quantity, then removes the line.
 * Best-effort — endpoints/markup change often and need live tuning.
 */
async function cartQuantityProbe(client: AxiosInstance, offerListingId: string): Promise<number | null> {
  try {
    const addRes = await client.post<string>(
      'https://www.amazon.com/gp/add-to-cart/json',
      new URLSearchParams({ 'offerListingId.1': offerListingId, 'quantity.1': '990' }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' } },
    )
    const body = typeof addRes.data === 'string' ? addRes.data : JSON.stringify(addRes.data)
    // The response (or a follow-up cart view) echoes the actual quantity added
    // and/or a "quantity limit" when stock < requested.
    const added = body.match(/"quantity"\s*:\s*(\d+)/i)?.[1]
      ?? body.match(/maximum[^0-9]*(\d+)/i)?.[1]
      ?? null
    // Best-effort cleanup: set the line quantity to 0 so we don't leave it in the cart.
    try {
      await client.post(
        'https://www.amazon.com/gp/add-to-cart/json',
        new URLSearchParams({ 'offerListingId.1': offerListingId, 'quantity.1': '0' }).toString(),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' } },
      )
    } catch { /* cleanup is best-effort */ }
    return added ? Number(added) : null
  } catch {
    return null
  }
}

/**
 * Probe stock for every offer of an ASIN. Returns per-offer results keyed by
 * sellerId when available. Always resolves (never throws); an empty array means
 * "couldn't read anything" (blocked, not configured, or markup changed).
 */
export async function probeAsinStock(asin: string, cfg: StockProbeConfig): Promise<OfferStock[]> {
  const client = makeClient(cfg)
  let offers: OfferStock[] = []
  try {
    offers = await fetchAodOffers(client, asin)
  } catch {
    return []
  }
  if (!cfg.allowCart) return offers

  // Opt-in precise probe for offers we couldn't read from text (cap to 12 to
  // bound cart churn and request volume).
  let probed = 0
  for (const o of offers) {
    if (probed >= 12) break
    if (o.unitsLeft != null || !o.offerListingId) continue
    const n = await cartQuantityProbe(client, o.offerListingId)
    if (n != null) { o.unitsLeft = n; o.source = 'cart-probe' }
    probed++
    await sleep(1_500)
  }
  return offers
}
