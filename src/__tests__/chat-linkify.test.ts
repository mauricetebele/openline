import {
  splitChatTextWithLinks,
  stripChatUrlTrailingPunctuation,
  toSafeChatHref,
} from '@/lib/chat-linkify'

function joined(text: string) {
  return splitChatTextWithLinks(text).map(s => s.value).join('')
}

describe('splitChatTextWithLinks', () => {
  it('returns plain text unchanged', () => {
    expect(splitChatTextWithLinks('Hello team, no links here.')).toEqual([
      { type: 'text', value: 'Hello team, no links here.' },
    ])
  })

  it('linkifies a single https URL', () => {
    expect(splitChatTextWithLinks('See https://example.com/docs')).toEqual([
      { type: 'text', value: 'See ' },
      { type: 'link', value: 'https://example.com/docs', href: 'https://example.com/docs' },
    ])
  })

  it('linkifies http URLs and multiple URLs in one message', () => {
    expect(splitChatTextWithLinks('A http://a.example/x and https://b.example/y')).toEqual([
      { type: 'text', value: 'A ' },
      { type: 'link', value: 'http://a.example/x', href: 'http://a.example/x' },
      { type: 'text', value: ' and ' },
      { type: 'link', value: 'https://b.example/y', href: 'https://b.example/y' },
    ])
  })

  it('keeps query params and fragments on the link', () => {
    const url = 'https://example.com/search?q=openline&page=2#results'
    expect(splitChatTextWithLinks(`Go ${url} now`)).toEqual([
      { type: 'text', value: 'Go ' },
      { type: 'link', value: url, href: url },
      { type: 'text', value: ' now' },
    ])
  })

  it('strips trailing punctuation without eating it', () => {
    expect(splitChatTextWithLinks('Visit https://example.com.')).toEqual([
      { type: 'text', value: 'Visit ' },
      { type: 'link', value: 'https://example.com', href: 'https://example.com' },
      { type: 'text', value: '.' },
    ])
    expect(splitChatTextWithLinks('See https://example.com, https://other.test!')).toEqual([
      { type: 'text', value: 'See ' },
      { type: 'link', value: 'https://example.com', href: 'https://example.com' },
      { type: 'text', value: ', ' },
      { type: 'link', value: 'https://other.test', href: 'https://other.test' },
      { type: 'text', value: '!' },
    ])
    expect(splitChatTextWithLinks('(https://example.com/path)')).toEqual([
      { type: 'text', value: '(' },
      { type: 'link', value: 'https://example.com/path', href: 'https://example.com/path' },
      { type: 'text', value: ')' },
    ])
    expect(splitChatTextWithLinks('Really? https://example.com?')).toEqual([
      { type: 'text', value: 'Really? ' },
      { type: 'link', value: 'https://example.com', href: 'https://example.com' },
      { type: 'text', value: '?' },
    ])
    expect(splitChatTextWithLinks('Wait: https://example.com; next')).toEqual([
      { type: 'text', value: 'Wait: ' },
      { type: 'link', value: 'https://example.com', href: 'https://example.com' },
      { type: 'text', value: '; next' },
    ])
  })

  it('preserves balanced parentheses inside a URL', () => {
    const url = 'https://en.wikipedia.org/wiki/Foo_(bar)'
    expect(splitChatTextWithLinks(`Read ${url}.`)).toEqual([
      { type: 'text', value: 'Read ' },
      { type: 'link', value: url, href: url },
      { type: 'text', value: '.' },
    ])
  })

  it('preserves multiline text and line breaks around URLs', () => {
    const text = 'Line one\nhttps://example.com/a\nLine three'
    expect(splitChatTextWithLinks(text)).toEqual([
      { type: 'text', value: 'Line one\n' },
      { type: 'link', value: 'https://example.com/a', href: 'https://example.com/a' },
      { type: 'text', value: '\nLine three' },
    ])
    expect(joined(text)).toBe(text)
  })

  it('normalizes www. URLs to https hrefs', () => {
    expect(splitChatTextWithLinks('See www.example.com/path')).toEqual([
      { type: 'text', value: 'See ' },
      { type: 'link', value: 'www.example.com/path', href: 'https://www.example.com/path' },
    ])
  })

  it('does not linkify javascript: or other unsafe schemes', () => {
    const samples = [
      'javascript:alert(1)',
      'Click javascript:alert(document.cookie)',
      'data:text/html,hi',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
    ]
    for (const text of samples) {
      const segs = splitChatTextWithLinks(text)
      expect(segs.every(s => s.type === 'text')).toBe(true)
      expect(joined(text)).toBe(text)
    }
  })

  it('returns an empty list for empty input', () => {
    expect(splitChatTextWithLinks('')).toEqual([])
  })
})

describe('toSafeChatHref', () => {
  it('allows only http and https', () => {
    expect(toSafeChatHref('https://example.com')).toBe('https://example.com')
    expect(toSafeChatHref('http://example.com')).toBe('http://example.com')
    expect(toSafeChatHref('www.example.com')).toBe('https://www.example.com')
    expect(toSafeChatHref('javascript:alert(1)')).toBeNull()
    expect(toSafeChatHref('data:text/html,hi')).toBeNull()
    expect(toSafeChatHref('file:///tmp/x')).toBeNull()
  })
})

describe('stripChatUrlTrailingPunctuation', () => {
  it('strips a trailing period and keeps inner punctuation', () => {
    expect(stripChatUrlTrailingPunctuation('https://example.com/a.b.')).toEqual({
      core: 'https://example.com/a.b',
      trailing: '.',
    })
  })
})
