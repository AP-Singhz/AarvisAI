import { lookup } from 'node:dns/promises'
import net from 'node:net'

// Live web knowledge for the agent. Tavily (free 1,000 searches/month) is used when a key is configured;
// otherwise a keyless blend of Google News RSS, Wikipedia and DuckDuckGo answers keeps current-events questions working.
const userAgent = 'AarvisAI/1.0 (personal assistant; https://github.com/AP-Singhz/AarvisAI)'

const decode = (text) => String(text ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))

const stripHtml = (html) => decode(String(html)
  .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n')
  .replace(/<[^>]+>/g, ' '))
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()

async function getJson(url, fetcher, init = {}) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(10_000), ...init, headers: { 'User-Agent': userAgent, ...init.headers } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

async function tavily(query, apiKey, topic, fetcher) {
  const result = await getJson('https://api.tavily.com/search', fetcher, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, topic, search_depth: 'basic', max_results: 6, include_answer: true }),
  })
  return {
    provider: 'tavily',
    answer: result.answer ?? '',
    results: (result.results ?? []).map((item) => ({ title: item.title, url: item.url, snippet: String(item.content ?? '').slice(0, 500), published: item.published_date })),
  }
}

async function googleNews(query, fetcher) {
  const url = `https://news.google.com/rss/search?${new URLSearchParams({ q: query, hl: 'en-CA', gl: 'CA', ceid: 'CA:en' })}`
  const response = await fetcher(url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': userAgent } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const xml = await response.text()
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 6).map(([, item]) => ({
    title: decode(/<title>([\s\S]*?)<\/title>/.exec(item)?.[1]),
    url: decode(/<link>([\s\S]*?)<\/link>/.exec(item)?.[1]),
    snippet: decode(/<source[^>]*>([\s\S]*?)<\/source>/.exec(item)?.[1]),
    published: decode(/<pubDate>([\s\S]*?)<\/pubDate>/.exec(item)?.[1]),
  }))
}

async function wikipedia(query, fetcher) {
  const search = await getJson(`https://en.wikipedia.org/w/api.php?${new URLSearchParams({ action: 'query', list: 'search', srsearch: query, format: 'json', srlimit: '2', origin: '*' })}`, fetcher)
  const titles = (search.query?.search ?? []).map((item) => item.title)
  if (!titles.length) return []
  // The whole lead section (not just the first paragraph) is where Wikipedia names current office-holders, champions, etc.
  const intro = await getJson(`https://en.wikipedia.org/w/api.php?${new URLSearchParams({ action: 'query', prop: 'extracts', exintro: '1', explaintext: '1', redirects: '1', titles: titles.join('|'), format: 'json', formatversion: '2', origin: '*' })}`, fetcher)
  const pages = intro.query?.pages ?? []
  return titles.map((title) => pages.find((page) => page.title === title)).filter((page) => page?.extract).map((page) => ({
    title: page.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
    snippet: condense(page.extract),
  }))
}

function condense(text, limit = 2000) {
  const sentences = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text]
  const keep = new Set([0, 1, 2, sentences.length - 2, sentences.length - 1])
  sentences.forEach((sentence, index) => { if (/\b(current|currently|incumbent|presently|as of|since 20\d\d|in 20\d\d)\b/i.test(sentence)) keep.add(index) })
  return [...keep].filter((index) => index >= 0 && index < sentences.length).sort((a, b) => a - b).map((index) => sentences[index].trim()).join(' ').slice(0, limit)
}

async function duckduckgo(query, fetcher) {
  const result = await getJson(`https://api.duckduckgo.com/?${new URLSearchParams({ q: query, format: 'json', no_html: '1', skip_disambig: '1' })}`, fetcher)
  return { answer: result.Answer || result.AbstractText || '', url: result.AbstractURL || '' }
}

export async function webSearch(query, { apiKey = '', topic = 'general', fetcher = fetch } = {}) {
  const clean = String(query ?? '').trim().slice(0, 300)
  if (!clean) throw new Error('Search query is empty.')
  if (apiKey) {
    try { return { query: clean, retrievedAt: new Date().toISOString(), ...(await tavily(clean, apiKey, topic, fetcher)) } } catch (error) {
      console.error(`[search] Tavily failed, using free sources: ${error instanceof Error ? error.message : error}`)
    }
  }
  const [news, wiki, ddg] = await Promise.allSettled([googleNews(clean, fetcher), wikipedia(clean, fetcher), duckduckgo(clean, fetcher)])
  const results = [
    ...(wiki.status === 'fulfilled' ? wiki.value : []),
    ...(news.status === 'fulfilled' ? news.value : []),
  ]
  const answer = ddg.status === 'fulfilled' ? ddg.value.answer : ''
  if (!results.length && !answer) throw new Error('Web search returned nothing. Try different words.')
  return { query: clean, provider: 'free (Google News, Wikipedia, DuckDuckGo)', retrievedAt: new Date().toISOString(), answer, results }
}

function privateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  const lower = address.toLowerCase()
  return lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80') || lower.startsWith('::ffff:')
}

// Reads a public web page as text. Local and private network addresses are refused so a malicious email or page
// cannot make the agent call Aarvis's own bridge or other devices on the network.
export async function fetchPage(rawUrl, { fetcher = fetch, resolver = lookup } = {}) {
  let url
  try { url = new URL(String(rawUrl)) } catch { throw new Error('That is not a valid URL.') }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https pages can be read.')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (/^(localhost|.*\.local|.*\.internal|.*\.ts\.net)$/i.test(host)) throw new Error('Local network pages cannot be read.')
  const addresses = net.isIP(host) ? [{ address: host }] : await resolver(host, { all: true })
  if (!addresses.length || addresses.some((entry) => privateAddress(entry.address))) throw new Error('Local network pages cannot be read.')
  const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(12_000), headers: { 'User-Agent': userAgent, Accept: 'text/html,text/plain' } })
  if (response.status >= 300 && response.status < 400) {
    const next = response.headers.get('location')
    return { url: url.href, redirect: next ? new URL(next, url).href : '', text: 'The page redirected. Call fetch_page again with the redirect URL if it is needed.' }
  }
  if (!response.ok) throw new Error(`The page returned HTTP ${response.status}.`)
  const type = response.headers.get('content-type') ?? ''
  if (!/text\/|html|json|xml/.test(type)) throw new Error(`Unsupported content type ${type || 'unknown'}.`)
  const body = (await response.text()).slice(0, 600_000)
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '').trim()
  return { url: url.href, title, text: (/html/.test(type) ? stripHtml(body) : body).slice(0, 8000) }
}
