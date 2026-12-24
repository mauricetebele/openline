/**
 * Lightweight language helpers for CS Beta proposed responses.
 * Used on the client (show the translate button) and on the server (draft ingest
 * and on-demand translation). No network calls.
 */

export type CsBetaDetectedLanguage = {
  code: string
  name: string
  isEnglish: boolean
}

const ENGLISH_ALIASES = new Set([
  'en', 'eng', 'english', 'en-us', 'en-gb', 'en-au', 'en-ca', 'en_us', 'en_gb',
])

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', eng: 'English', english: 'English',
  es: 'Spanish', spa: 'Spanish', spanish: 'Spanish', espanol: 'Spanish', español: 'Spanish',
  fr: 'French', fra: 'French', fre: 'French', french: 'French', francais: 'French', français: 'French',
  pt: 'Portuguese', por: 'Portuguese', portuguese: 'Portuguese', portugues: 'Portuguese', português: 'Portuguese',
  de: 'German', deu: 'German', ger: 'German', german: 'German', deutsch: 'German',
  it: 'Italian', ita: 'Italian', italian: 'Italian', italiano: 'Italian',
  nl: 'Dutch', nld: 'Dutch', dut: 'Dutch', dutch: 'Dutch',
  zh: 'Chinese', zho: 'Chinese', chi: 'Chinese', chinese: 'Chinese',
  ja: 'Japanese', jpn: 'Japanese', japanese: 'Japanese',
  ko: 'Korean', kor: 'Korean', korean: 'Korean',
  ar: 'Arabic', ara: 'Arabic', arabic: 'Arabic',
  ru: 'Russian', rus: 'Russian', russian: 'Russian',
  hi: 'Hindi', hin: 'Hindi', hindi: 'Hindi',
  pl: 'Polish', pol: 'Polish', polish: 'Polish',
  vi: 'Vietnamese', vie: 'Vietnamese', vietnamese: 'Vietnamese',
  tl: 'Tagalog', tgl: 'Tagalog', tagalog: 'Tagalog', filipino: 'Tagalog', fil: 'Tagalog',
}

const SPANISH_MARKERS = [
  'hola', 'gracias', 'pedido', 'envio', 'enviado', 'usted', 'ustedes', 'devolucion',
  'reembolso', 'seguimiento', 'disculpe', 'lamentamos', 'podemos', 'puede', 'paquete',
  'etiqueta', 'autorizada', 'buenas', 'estimado', 'estimada', 'nosotros', 'tambien',
  'porque', 'cuando', 'donde', 'tiene', 'tenemos', 'hacer', 'favor', 'su', 'sus',
]
const FRENCH_MARKERS = [
  'bonjour', 'merci', 'commande', 'vous', 'nous', 'avec', 'pour', 'votre', 'colis',
  'retour', 'remboursement', 'desole', 'pouvez', 'etre', 'cette', 'dans',
]
const PORTUGUESE_MARKERS = [
  'obrigado', 'obrigada', 'voce', 'nao', 'encomenda', 'pedido', 'envio', 'devolucao',
  'reembolso', 'ola', 'seu', 'sua', 'para', 'com', 'uma',
]
const GERMAN_MARKERS = [
  'danke', 'bitte', 'bestellung', 'nicht', 'und', 'sie', 'ihre', 'ihr', 'paket',
  'rucksendung', 'erstattung', 'konnen', 'haben', 'wird',
]
const ITALIAN_MARKERS = [
  'ciao', 'grazie', 'ordine', 'spedizione', 'reso', 'rimborso', 'prego', 'suo',
  'sua', 'possiamo', 'pacco', 'etichetta',
]
const ENGLISH_MARKERS = [
  'the', 'and', 'you', 'your', 'we', 'will', 'please', 'order', 'thank', 'thanks',
  'this', 'that', 'with', 'from', 'have', 'has', 'for', 'can', 'our', 'return',
  'refund', 'shipping', 'package', 'hello', 'hi',
]

export function normalizeLanguageLabel(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export function isEnglishLanguageLabel(value: string | null | undefined): boolean {
  if (!value?.trim()) return false
  const n = value.trim().toLowerCase().replace(/_/g, '-')
  return ENGLISH_ALIASES.has(n) || n.startsWith('en-')
}

export function languageDisplayName(value: string | null | undefined, fallback = 'the original language'): string {
  if (!value?.trim()) return fallback
  const n = value.trim().toLowerCase()
  return LANGUAGE_NAMES[n] ?? value.trim()
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

function wordsOf(text: string): string[] {
  return fold(text).match(/[a-z]+/g) ?? []
}

function scoreMarkers(words: string[], markers: string[]): number {
  const set = new Set(words)
  let score = 0
  for (const m of markers) if (set.has(m)) score += 1
  return score
}

function scriptLanguage(text: string): CsBetaDetectedLanguage | null {
  if (/[\u3040-\u30ff]/.test(text) || /[\u3400-\u9fff]/.test(text)) {
    return /[\u3040-\u30ff]/.test(text)
      ? { code: 'ja', name: 'Japanese', isEnglish: false }
      : { code: 'zh', name: 'Chinese', isEnglish: false }
  }
  if (/[\uac00-\ud7af]/.test(text)) return { code: 'ko', name: 'Korean', isEnglish: false }
  if (/[\u0600-\u06ff]/.test(text)) return { code: 'ar', name: 'Arabic', isEnglish: false }
  if (/[\u0400-\u04ff]/.test(text)) return { code: 'ru', name: 'Russian', isEnglish: false }
  if (/[\u0900-\u097f]/.test(text)) return { code: 'hi', name: 'Hindi', isEnglish: false }
  return null
}

export function detectCsBetaLanguage(text: string | null | undefined): CsBetaDetectedLanguage {
  const sample = (text ?? '').trim()
  if (!sample) return { code: 'en', name: 'English', isEnglish: true }

  const script = scriptLanguage(sample)
  if (script) return script

  const words = wordsOf(sample)
  const spanish = scoreMarkers(words, SPANISH_MARKERS) + (/[¿¡ñ]/i.test(sample) ? 3 : 0)
  const french = scoreMarkers(words, FRENCH_MARKERS) + (/[àâçéèêëîïôùûü]/i.test(sample) && /\b(vous|nous|bonjour|merci)\b/i.test(sample) ? 2 : 0)
  const portuguese = scoreMarkers(words, PORTUGUESE_MARKERS) + (/[ãõ]/i.test(sample) ? 2 : 0)
  const german = scoreMarkers(words, GERMAN_MARKERS) + (/[äöüß]/i.test(sample) ? 2 : 0)
  const italian = scoreMarkers(words, ITALIAN_MARKERS)
  const english = scoreMarkers(words, ENGLISH_MARKERS)

  const ranked: { code: string; name: string; score: number }[] = [
    { code: 'es', name: 'Spanish', score: spanish },
    { code: 'fr', name: 'French', score: french },
    { code: 'pt', name: 'Portuguese', score: portuguese },
    { code: 'de', name: 'German', score: german },
    { code: 'it', name: 'Italian', score: italian },
  ]
  ranked.sort((a, b) => b.score - a.score)
  const best = ranked[0]

  if (best.score >= 3 && best.score > english) {
    return { code: best.code, name: best.name, isEnglish: false }
  }
  if (english >= 2) return { code: 'en', name: 'English', isEnglish: true }
  if (best.score >= 2 && best.score >= english) {
    return { code: best.code, name: best.name, isEnglish: false }
  }
  return { code: 'en', name: 'English', isEnglish: true }
}

export function resolveCsBetaResponseLanguage(opts: {
  proposedResponse?: string | null
  proposedResponseLanguage?: string | null
}): CsBetaDetectedLanguage {
  const labeled = normalizeLanguageLabel(opts.proposedResponseLanguage)
  if (labeled) {
    const name = languageDisplayName(labeled, labeled)
    const isEnglish = isEnglishLanguageLabel(labeled) || isEnglishLanguageLabel(name)
    return {
      code: isEnglish ? 'en' : labeled,
      name: isEnglish ? 'English' : name,
      isEnglish,
    }
  }
  return detectCsBetaLanguage(opts.proposedResponse)
}

export function shouldOfferCsBetaEnglishTranslate(opts: {
  proposedResponse?: string | null
  proposedResponseLanguage?: string | null
  proposedResponseEnglish?: string | null
}): boolean {
  if (!opts.proposedResponse?.trim()) return false
  const resolved = resolveCsBetaResponseLanguage(opts)
  if (resolved.isEnglish && detectCsBetaLanguage(opts.proposedResponse).isEnglish) return false
  if (opts.proposedResponseEnglish?.trim()) return true
  return !resolved.isEnglish
}

export function englishViewCaption(languageName: string): string {
  return `English view — message will still send in ${languageName}`
}
