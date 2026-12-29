import type { LLMProvider } from './types'
import type { CallTimings, GenerateRequest, GenerateResponse, ModelInfo } from '../types'
import { normalizeExtras, normalizeVoiceOutputs, estimateMaxTokens, buildOutputSchema, toStrictSchema, EXTRA_OUTPUT_KEYS } from '../utils/extraOutputs'
import { providerConfigs } from '../store'

const API_VERSION = '2023-06-01'

/** The model picked when the saved one is gone from the list. */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-6'

/**
 * Used when the live list can't be fetched (no key yet, offline). Every entry takes
 * images, structured outputs and `effort`.
 */
const FALLBACK_MODELS: ModelInfo[] = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', supportsVision: true },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', supportsVision: true },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', supportsVision: true },
]

/** Which models take `output_config.effort`, filled from the live list's capabilities. */
const effortSupport = new Map<string, boolean>(FALLBACK_MODELS.map((m) => [m.id, true]))

/**
 * Models that accept the server-side refusal fallback. On a safety decline the API
 * re-runs the request on a fallback model inside the same call, instead of the
 * caption simply failing. Other models reject the parameter.
 */
const FALLBACK_CAPABLE = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

/** Headroom for thinking, which current models can't turn off and which counts against max_tokens. */
const THINKING_HEADROOM = 8000

function getApiKey(): string {
  return providerConfigs.value.anthropic?.apiKey || ''
}

function headers(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': API_VERSION,
    ...extra,
  }
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => ({}))
  return data.error?.message || fallback
}

export const anthropicProvider: LLMProvider = {
  id: 'anthropic',
  name: 'Claude (Anthropic)',
  supportsVision: true,

  async testConnection() {
    const apiKey = getApiKey()
    if (!apiKey) return { ok: false, error: 'No API key configured' }

    // Listing models checks the key without spending tokens or naming a model that
    // may since have been retired.
    try {
      const res = await fetch('/api/anthropic/v1/models?limit=1', { headers: headers(apiKey) })
      if (!res.ok) return { ok: false, error: await errorMessage(res, `HTTP ${res.status}`) }
      return { ok: true }
    } catch {
      return { ok: false, error: 'Cannot reach Anthropic API via proxy' }
    }
  },

  async listModels(): Promise<ModelInfo[]> {
    const apiKey = getApiKey()
    if (!apiKey) return FALLBACK_MODELS

    try {
      const res = await fetch('/api/anthropic/v1/models?limit=100', { headers: headers(apiKey) })
      if (!res.ok) return FALLBACK_MODELS
      const data = await res.json()
      const models: ModelInfo[] = []
      for (const m of data.data ?? []) {
        const caps = m.capabilities
        // Skip models that can't see images or return schema-bound JSON. When the
        // API sends no capabilities for a model, keep it and let a call decide.
        if (caps?.image_input?.supported === false) continue
        if (caps?.structured_outputs?.supported === false) continue
        effortSupport.set(m.id, caps?.effort?.supported === true)
        models.push({ id: m.id, name: m.display_name || m.id, supportsVision: true })
      }
      if (models.length === 0) return FALLBACK_MODELS

      // The API lists newest first, which puts the priciest tier at the top. The
      // first entry is what a stale saved model falls back to, so lead with the
      // configured default, then the app default.
      const preferred = [providerConfigs.value.anthropic?.defaultModel, ANTHROPIC_DEFAULT_MODEL]
      for (const id of preferred.reverse()) {
        const i = models.findIndex((m) => m.id === id)
        if (i > 0) models.unshift(...models.splice(i, 1))
      }
      return models
    } catch {
      return FALLBACK_MODELS
    }
  },

  async generate(req: GenerateRequest): Promise<GenerateResponse> {
    const apiKey = getApiKey()
    if (!apiKey) throw new Error('No Anthropic API key configured')

    const content: any[] = []

    // Add images as content blocks. With more than one, each is preceded by a label
    // so the model can tell the files apart — without it a grid image sitting next
    // to single frames gets its panels counted as separate pictures.
    for (const [i, img] of req.images.entries()) {
      if (req.images.length > 1) {
        content.push({ type: 'text', text: `Image ${i + 1} of ${req.images.length}:` })
      }
      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: img.mimeType,
          data: img.base64,
        },
      })
    }

    // Add user text
    content.push({ type: 'text', text: req.userPrompt })

    const imageCount = req.imageCount ?? req.images.length
    const wantCaption = req.wantCaption !== false

    // Same schema both providers use — caption keys drop out when the caption
    // wasn't asked for — reduced to the subset structured outputs accept.
    const schema = toStrictSchema(buildOutputSchema({
      templateLLMFields: req.templateLLMFields,
      wantCaption: req.wantCaption,
      extraOutputs: req.extraOutputs,
      imageCount,
      threadsBudget: req.threadsBudget,
      voices: req.voices,
      captionBudget: req.captionBudget,
    }))

    // Current models reject a forced tool call (`tool_choice` of type "tool"), so
    // the JSON comes back through structured outputs as the response text.
    const outputConfig: Record<string, any> = { format: { type: 'json_schema', schema } }
    // Captions are not hard reasoning; low effort keeps the always-on thinking short.
    if (effortSupport.get(req.model)) outputConfig.effort = 'low'

    const useFallback = FALLBACK_CAPABLE.test(req.model)
    const body = JSON.stringify({
      model: req.model,
      // Sized to what was requested — a flat ceiling truncates long carousels
      max_tokens: estimateMaxTokens(wantCaption, req.extraOutputs, imageCount, req.voices?.length) + THINKING_HEADROOM,
      system: req.systemPrompt,
      messages: [{ role: 'user', content }],
      output_config: outputConfig,
      ...(useFallback ? { fallbacks: 'default' } : {}),
    })

    const startedAt = performance.now()
    const send = () => fetch('/api/anthropic/v1/messages', {
      method: 'POST',
      headers: headers(apiKey, useFallback ? { 'anthropic-beta': FALLBACK_BETA } : {}),
      body,
    })

    let res = await send()
    if (!res.ok) throw new Error(await errorMessage(res, `Anthropic API error: ${res.status}`))
    let data = await res.json()

    // The output can occasionally fail to match the schema; the docs say to discard
    // it, and a resend usually succeeds.
    if (data.stop_reason === 'schema_enforcement_failed') {
      res = await send()
      if (!res.ok) throw new Error(await errorMessage(res, `Anthropic API error: ${res.status}`))
      data = await res.json()
    }

    const raw = JSON.stringify(data, null, 2)

    // The API reports tokens, not durations, so the breakdown stays empty here
    // and only the wall clock is comparable against a local model.
    const timings: CallTimings = {
      wallMs: performance.now() - startedAt,
      promptTokens: data.usage?.input_tokens,
      genTokens: data.usage?.output_tokens,
    }

    if (data.stop_reason === 'refusal') {
      throw new Error('Claude declined to write about these images. Try another model, or a local one.')
    }
    if (data.stop_reason === 'schema_enforcement_failed') {
      throw new Error('Claude returned output that did not match the expected shape twice. Try again.')
    }
    // A truncated response is cut-off JSON. Fail loudly instead of handing back a
    // half-filled result that looks like the model simply stopped early.
    if (data.stop_reason === 'max_tokens') {
      throw new Error(
        `The model ran out of room before finishing${imageCount > 1 ? ` all ${imageCount} images` : ''}. ` +
        `Try fewer images, or turn off an output you don't need.`
      )
    }

    // Thinking and fallback notices come back as their own blocks. After a fallback,
    // the declined model's unfinished JSON can sit before the notice, so the answer
    // is the last text block.
    const textBlocks = (data.content ?? []).filter((c: any) => c.type === 'text')
    const text = textBlocks.length ? textBlocks[textBlocks.length - 1].text : ''
    let output: any
    try {
      output = JSON.parse(text)
    } catch {
      throw new Error('Unexpected response format from Anthropic API')
    }

    const extras = normalizeExtras(output, req.extraOutputs, imageCount)

    // Template mode: return all fills as llmFills
    if (req.templateLLMFields) {
      // Extras share the output but are not template placeholders — keep them out of the fills
      const fills = Object.fromEntries(
        Object.entries(output as Record<string, string>)
          .filter(([k]) => !(EXTRA_OUTPUT_KEYS as readonly string[]).includes(k))
      )
      return {
        title: '',
        caption: '',
        hashtags: [],
        templateFields: {},
        llmFills: fills,
        raw,
        timings,
        ...extras,
        ...normalizeVoiceOutputs(output, req.voices, req.templateLLMFields?.map((f) => f.key)),
      }
    }
    return {
      title: output.title || '',
      caption: output.caption || '',
      hashtags: (output.hashtags || []).map((h: string) => h.replace(/^#/, '')),
      templateFields: {},
      raw,
      timings,
      ...extras,
      ...normalizeVoiceOutputs(output, req.voices),
    }
  },
}
