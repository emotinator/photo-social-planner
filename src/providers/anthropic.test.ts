import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The real store reads localStorage at import; the provider only needs the key.
vi.mock('../store', () => ({
  providerConfigs: { value: { anthropic: { id: 'anthropic', enabled: true, apiKey: 'test-key', defaultModel: 'claude-sonnet-4-20250514' } } },
}))

import { anthropicProvider } from './anthropic'

type Call = { url: string; init: RequestInit }
let calls: Call[]

function respondWith(...bodies: any[]) {
  calls = []
  const queue = [...bodies]
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    const body = queue.length > 1 ? queue.shift() : queue[0]
    return new Response(JSON.stringify(body), { status: body?.type === 'error' ? 400 : 200 })
  }))
}

function message(output: unknown, stop_reason = 'end_turn') {
  return {
    stop_reason,
    usage: { input_tokens: 100, output_tokens: 50 },
    content: [
      { type: 'thinking', thinking: '' },
      { type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) },
    ],
  }
}

const image = { base64: 'AAAA', mimeType: 'image/jpeg' }
const baseReq = {
  model: 'claude-opus-5-6',
  systemPrompt: 'sys',
  userPrompt: 'user',
  images: [image, image],
  extraOutputs: { altText: true },
} as any

beforeEach(() => vi.stubGlobal('performance', { now: () => 0 }))
afterEach(() => vi.unstubAllGlobals())

describe('anthropic provider — request', () => {
  it('asks for structured JSON instead of forcing a tool call', async () => {
    respondWith(message({ title: 'T', caption: 'C', hashtags: ['#a'], altText: ['one', 'two'] }))
    await anthropicProvider.generate(baseReq)

    const body = JSON.parse(calls[0].init.body as string)
    expect(body.tool_choice).toBeUndefined()
    expect(body.tools).toBeUndefined()
    expect(body.output_config.format.type).toBe('json_schema')
    expect(body.output_config.format.schema.additionalProperties).toBe(false)
    expect(JSON.stringify(body.output_config.format.schema)).not.toContain('maxItems')
    expect(body.output_config.effort).toBe('low')
    expect(body.fallbacks).toBe('default')
    expect((calls[0].init.headers as Record<string, string>)['anthropic-beta']).toBe('server-side-fallback-2026-07-01')
    expect(body.temperature).toBeUndefined()
  })

  it('labels each image when there are several', async () => {
    respondWith(message({ title: 'T', caption: 'C', hashtags: [], altText: ['one', 'two'] }))
    await anthropicProvider.generate(baseReq)
    const content = JSON.parse(calls[0].init.body as string).messages[0].content
    expect(content.map((c: any) => c.type)).toEqual(['text', 'image', 'text', 'image', 'text'])
    expect(content[2].text).toBe('Image 2 of 2:')
  })

  it('leaves out fallbacks on models that reject them', async () => {
    respondWith(message({ title: 'T', caption: 'C', hashtags: [], altText: ['a', 'b'] }))
    await anthropicProvider.generate({ ...baseReq, model: 'claude-haiku-5-5' })
    const body = JSON.parse(calls[0].init.body as string)
    expect(body.fallbacks).toBeUndefined()
    expect((calls[0].init.headers as Record<string, string>)['anthropic-beta']).toBeUndefined()
  })
})

describe('anthropic provider — response', () => {
  it('reads the JSON from the text block and strips # from hashtags', async () => {
    respondWith(message({ title: 'T', caption: 'C', hashtags: ['#a', 'b'], altText: ['one', 'two'] }))
    const res = await anthropicProvider.generate(baseReq)
    expect(res.title).toBe('T')
    expect(res.hashtags).toEqual(['a', 'b'])
    expect(res.altText).toEqual(['one', 'two'])
  })

  it('reads the answer from the last text block after a fallback', async () => {
    respondWith({
      stop_reason: 'end_turn',
      content: [
        { type: 'text', text: '{"title": "half' },
        { type: 'fallback', from: { model: 'claude-opus-5-6' }, to: { model: 'claude-opus-4-8' } },
        { type: 'text', text: JSON.stringify({ title: 'Whole', caption: 'C', hashtags: [], altText: ['a', 'b'] }) },
      ],
    })
    expect((await anthropicProvider.generate(baseReq)).title).toBe('Whole')
  })

  it('keeps alt text out of template fills', async () => {
    respondWith(message({ headline: 'H', altText: ['one', 'two'] }))
    const res = await anthropicProvider.generate({ ...baseReq, templateLLMFields: [{ key: 'headline' }] })
    expect(res.llmFills).toEqual({ headline: 'H' })
    expect(res.altText).toEqual(['one', 'two'])
  })

  it('resends once when the output misses the schema', async () => {
    respondWith(message('', 'schema_enforcement_failed'), message({ title: 'T', caption: 'C', hashtags: [], altText: ['a', 'b'] }))
    const res = await anthropicProvider.generate(baseReq)
    expect(calls).toHaveLength(2)
    expect(res.title).toBe('T')
  })

  it('says so when Claude declines', async () => {
    respondWith(message('', 'refusal'))
    await expect(anthropicProvider.generate(baseReq)).rejects.toThrow(/declined/)
  })

  it('fails loudly when the output is cut off', async () => {
    respondWith(message('{"title":', 'max_tokens'))
    await expect(anthropicProvider.generate(baseReq)).rejects.toThrow(/ran out of room/)
  })

  it('passes the API error message through', async () => {
    respondWith({ type: 'error', error: { message: 'model: not found' } })
    await expect(anthropicProvider.generate(baseReq)).rejects.toThrow('model: not found')
  })
})

describe('anthropic provider — models', () => {
  it('lists vision models from the API, default first, and skips the rest', async () => {
    respondWith({
      data: [
        { id: 'claude-fable-5-2', display_name: 'Claude Fable 5.2', capabilities: { image_input: { supported: true }, structured_outputs: { supported: true }, effort: { supported: true } } },
        { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', capabilities: { image_input: { supported: true }, structured_outputs: { supported: true }, effort: { supported: true } } },
        { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', capabilities: { image_input: { supported: true }, structured_outputs: { supported: true }, effort: { supported: false } } },
        { id: 'text-only', display_name: 'Text only', capabilities: { image_input: { supported: false } } },
      ],
    })
    const models = await anthropicProvider.listModels()
    expect(models.map((m) => m.id)).toEqual(['claude-opus-5-6', 'claude-fable-5-2', 'claude-haiku-4-5'])
    expect(calls[0].url).toContain('/v1/models')

    // a model without effort support gets no effort setting
    respondWith(message({ title: 'T', caption: 'C', hashtags: [], altText: ['a', 'b'] }))
    await anthropicProvider.generate({ ...baseReq, model: 'claude-haiku-4-5' })
    expect(JSON.parse(calls[0].init.body as string).output_config.effort).toBeUndefined()
  })

  it('falls back to a current static list when the API is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    const models = await anthropicProvider.listModels()
    expect(models[0].id).toBe('claude-opus-5-6')
  })

  it('tests the connection without sending a message', async () => {
    respondWith({ data: [] })
    expect(await anthropicProvider.testConnection()).toEqual({ ok: true })
    expect(calls[0].url).toContain('/v1/models')
    expect(calls[0].init.method).toBeUndefined()
  })
})
