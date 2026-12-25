/**
 * Detect irate / angry buyer tone from the buyer's written message.
 * Amazon wrapper boilerplate is stripped first so phrases like
 * "Report suspicious activity" do not create false positives.
 */
import { extractBuyerWrittenMessage } from './buyer-message'

const ANGRY_PHRASE_RE = /\b(outrageous|unacceptable|scam(?:mer|med)?|fraud(?:ulent)?|ripped off|stolen|ridiculous|horrible|the worst|worst (?:seller|service|experience|company)|report you|bbb|better business bureau|attorney|lawyer|chargeback|a-?to-?z(?: guarantee)?|somebody gotta take responsibility|never buying|disgust(?:ed|ing)|furious|livid|pathetic|incompetent)\b/i

const PROFANITY_RE = /\b(fuck(?:ing|ed)?|shit(?:ty)?|bullshit|asshole|bitch|damn(?:it)?|goddamn|piss(?:ed)? off|wtf|stfu)\b/i

const COMPLAINT_RE = /\b(never|not|refund|return|scam|stolen|unacceptable|horrible|worst|lawyer|attorney|chargeback|angry|mad|upset)\b/i

function buyerText(raw: string | null | undefined): string {
  if (!raw?.trim()) return ''
  return extractBuyerWrittenMessage(raw).buyerText
}

function letterStats(text: string): { letters: number; upperRatio: number } {
  let letters = 0
  let upper = 0
  for (const ch of text) {
    if (ch >= 'A' && ch <= 'Z') {
      letters += 1
      upper += 1
    } else if (ch >= 'a' && ch <= 'z') {
      letters += 1
    }
  }
  return { letters, upperRatio: letters ? upper / letters : 0 }
}

function isAngryShouting(text: string): boolean {
  const { letters, upperRatio } = letterStats(text)
  if (letters < 20 || upperRatio < 0.72) return false
  const bangs = (text.match(/!/g) ?? []).length
  return bangs >= 1 || COMPLAINT_RE.test(text)
}

export function isCsBetaAngryCustomer(latestBuyerMessage?: string | null, subject?: string | null): boolean {
  const text = buyerText(latestBuyerMessage) || (subject ?? '').trim()
  if (!text) return false
  if (ANGRY_PHRASE_RE.test(text) || PROFANITY_RE.test(text)) return true
  return isAngryShouting(text)
}
