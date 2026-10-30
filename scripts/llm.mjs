// Model adapters for the agent loop. Both providers receive the same tool declarations and the same executor,
// so the agent behaves identically whichever brain is available. Gemini is preferred; Ollama keeps Aarvis
// working (more slowly and less cleverly) when there is no key, no internet or the free quota is exhausted.

const geminiEndpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions'

export class ModelError extends Error {
  constructor(message, { status = 0, retryable = false } = {}) {
    super(message)
    this.status = status
    this.retryable = retryable
  }
}

function stepText(steps) {
  return steps
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim()
}

function thoughtSummary(steps) {
  return steps
    .filter((step) => step.type === 'thought')
    .flatMap((step) => (Array.isArray(step.summary) ? step.summary : []))
    .filter((part) => (part?.type === undefined || part.type === 'text') && typeof part?.text === 'string')
    .map((part) => part.text.trim())
    .filter(Boolean)
}

async function geminiRequest(apiKey, body, fetcher, timeoutMs = 90_000, retryBusy = true) {
  try {
    return await geminiAttempt(apiKey, body, fetcher, timeoutMs)
  } catch (error) {
    // "High demand" 503s usually clear within a second or two; one retry beats downgrading the model.
    if (!retryBusy || error?.status !== 503) throw error
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return geminiAttempt(apiKey, body, fetcher, timeoutMs)
  }
}

async function geminiAttempt(apiKey, body, fetcher, timeoutMs) {
  let response
  try {
    response = await fetcher(geminiEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError'
    throw new ModelError(timedOut ? `Gemini took longer than ${Math.round(timeoutMs / 1000)}s.` : `Could not reach Gemini: ${error instanceof Error ? error.message : 'network error'}`, { retryable: true })
  }
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = result?.error?.message ?? `Gemini returned HTTP ${response.status}.`
    throw new ModelError(message, { status: response.status, retryable: response.status === 429 || response.status >= 500 })
  }
  return result
}

// thinking: 'low' answers quickly; 'high' makes the model reason through the plan first and returns a readable summary.
export async function runGemini({ apiKey, model, system, input, tools, execute, previousId, maxSteps = 12, fetcher = fetch, onTool, thinking = 'low', timeoutMs }) {
  const declarations = tools.map((tool) => ({ type: 'function', ...tool }))
  const offered = new Set(tools.map((tool) => tool.name))
  const generation_config = { thinking_level: thinking === 'high' ? 'high' : 'low', ...(thinking === 'high' ? { thinking_summaries: 'auto' } : {}) }
  const limit = timeoutMs ?? (thinking === 'high' ? 120_000 : 60_000)
  let request = { model, system_instruction: system, tools: declarations, input, generation_config, ...(previousId ? { previous_interaction_id: previousId } : {}) }
  const calls = []
  const reasoning = []
  for (let step = 0; step < maxSteps; step += 1) {
    const interaction = await geminiRequest(apiKey, request, fetcher, limit)
    const steps = Array.isArray(interaction.steps) ? interaction.steps : []
    reasoning.push(...thoughtSummary(steps))
    const pending = steps.filter((item) => item.type === 'function_call')
    if (!pending.length) {
      return { text: stepText(steps), interactionId: interaction.id ?? null, calls, reasoning, provider: 'gemini', model }
    }
    const results = []
    for (const call of pending) {
      const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {}
      onTool?.(call.name, args)
      const outcome = offered.has(call.name) ? await execute(call.name, args) : { error: `Tool ${call.name} is not available for this request.` }
      calls.push({ name: call.name, args, ok: !outcome?.error })
      results.push({ type: 'function_result', name: call.name, call_id: call.id, result: [{ type: 'text', text: JSON.stringify(outcome ?? {}) }] })
    }
    request = { model, system_instruction: system, tools: declarations, generation_config, previous_interaction_id: interaction.id, input: results }
  }
  throw new ModelError('The agent used too many steps without finishing. Try a more specific request.')
}

// Meta Model API (Muse) speaks the OpenAI Chat Completions protocol, so this runner works for any compatible endpoint.
export async function runMuse({ apiKey, baseUrl = 'https://api.meta.ai/v1', model, system, input, history = [], tools, execute, maxSteps = 12, fetcher = fetch, onTool, effort = 'high', timeoutMs = 150_000 }) {
  const messages = [{ role: 'developer', content: system }, ...history, { role: 'user', content: input }]
  const declarations = tools.map((tool) => ({ type: 'function', function: tool }))
  const offered = new Set(tools.map((tool) => tool.name))
  const calls = []
  const reasoning = []
  for (let step = 0; step < maxSteps; step += 1) {
    let response
    try {
      response = await fetcher(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({ model, messages, tools: declarations, reasoning_effort: effort }),
      })
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError'
      throw new ModelError(timedOut ? `Muse took longer than ${Math.round(timeoutMs / 1000)}s.` : `Could not reach Muse: ${error instanceof Error ? error.message : 'network error'}`, { retryable: true })
    }
    const result = await response.json().catch(() => ({}))
    if (!response.ok) {
      const message = result?.error?.message ?? (typeof result?.error === 'string' ? result.error : `Muse returned HTTP ${response.status}.`)
      throw new ModelError(message, { status: response.status, retryable: response.status === 429 || response.status >= 500 })
    }
    const message = result.choices?.[0]?.message ?? {}
    const thought = [message.reasoning_content, message.reasoning, message.reasoning_summary].find((value) => typeof value === 'string' && value.trim())
    if (thought) reasoning.push(thought.trim())
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    if (!toolCalls.length) {
      return { text: String(message.content ?? '').trim(), interactionId: null, calls, reasoning, provider: 'muse', model }
    }
    // The API rejects history that omits the assistant's tool_calls, so replay the message exactly.
    messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: toolCalls })
    for (const call of toolCalls) {
      const name = call.function?.name
      let args = call.function?.arguments ?? {}
      if (typeof args === 'string') { try { args = JSON.parse(args || '{}') } catch { args = {} } }
      onTool?.(name, args)
      const outcome = offered.has(name) ? await execute(name, args) : { error: `Tool ${name} is not available for this request.` }
      calls.push({ name, args, ok: !outcome?.error })
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(outcome ?? {}) })
    }
  }
  throw new ModelError('The agent used too many steps without finishing. Try a more specific request.')
}

export async function runOllama({ url, model, system, input, history = [], tools, execute, maxSteps = 6, fetcher = fetch, onTool }) {
  const messages = [{ role: 'system', content: system }, ...history, { role: 'user', content: input }]
  const declarations = tools.map((tool) => ({ type: 'function', function: tool }))
  const offered = new Set(tools.map((tool) => tool.name))
  const calls = []
  for (let step = 0; step < maxSteps; step += 1) {
    let response
    try {
      response = await fetcher(new URL('/api/chat', url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ model, messages, tools: declarations, stream: false, think: false, keep_alive: '60m', options: { temperature: 0.3, num_ctx: 16384 } }),
      })
    } catch {
      throw new ModelError('Could not reach local Ollama.', { retryable: false })
    }
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new ModelError(result?.error ?? `Ollama returned HTTP ${response.status}.`)
    const message = result.message ?? {}
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    if (!toolCalls.length) {
      const text = String(message.content ?? '').replace(/^[\s\S]*<\/think>/, '').replace(/<think>[\s\S]*$/, '').trim()
      return { text, interactionId: null, calls, provider: 'ollama', model }
    }
    messages.push({ role: 'assistant', content: message.content ?? '', tool_calls: toolCalls })
    for (const call of toolCalls) {
      const name = call.function?.name
      let args = call.function?.arguments ?? {}
      if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = {} } }
      onTool?.(name, args)
      const outcome = offered.has(name) ? await execute(name, args) : { error: `Tool ${name} is not available for this request.` }
      calls.push({ name, args, ok: !outcome?.error })
      messages.push({ role: 'tool', tool_name: name, content: JSON.stringify(outcome ?? {}) })
    }
  }
  throw new ModelError('The local model used too many steps without finishing.')
}

// Single-shot JSON helper used by background watchers (email triage). Falls back to Ollama when Gemini is unavailable.
export async function classifyJson({ gemini, ollama, system, input, fetcher = fetch }) {
  if (gemini?.apiKey) {
    for (const model of gemini.models) {
      try {
        const interaction = await geminiRequest(gemini.apiKey, {
          model, system_instruction: `${system}\nReply with a single JSON object only, no prose and no code fences.`, input, store: false,
          generation_config: { thinking_level: 'low' },
        }, fetcher, 45_000)
        const text = stepText(interaction.steps ?? [])
        return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
      } catch (error) {
        if (!(error instanceof ModelError && error.retryable) && !(error instanceof SyntaxError)) break
      }
    }
  }
  if (!ollama) throw new ModelError('No AI model is available to classify messages.')
  const response = await fetcher(new URL('/api/chat', ollama.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ model: ollama.model, stream: false, think: false, format: 'json', messages: [{ role: 'system', content: system }, { role: 'user', content: input }], options: { temperature: 0, num_ctx: 16384 } }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new ModelError(result?.error ?? `Ollama returned HTTP ${response.status}.`)
  return JSON.parse(result.message?.content ?? '{}')
}
