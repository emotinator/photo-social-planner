import type { ExtraOutputs, VoiceOutput } from '../types'
import { PLATFORMS, ALT_TEXT_MAX, ALT_TEXT_DESCRIPTION_TARGET } from '../types'

/**
 * Output-token ceiling for a generation request.
 *
 * A flat ceiling silently truncates large carousels: ten images of alt text alone
 * can outrun 2048 tokens, and a cut-off tool call comes back as a *partial* object
 * — the first few entries filled, the rest missing. So the ceiling is sized from
 * what was actually asked for.
 *
 * This is a ceiling, not a reservation: unused headroom costs nothing.
 */
const TOKENS_CAPTION = 1024   // title + caption + hashtags
const TOKENS_PER_ALT = 280    // ALT_TEXT_MAX chars ≈ 250 tokens, plus JSON escaping
const TOKENS_THREADS = 220
const TOKENS_MIN = 1024
const TOKENS_MAX = 16000      // far under any current vision model's output cap

export function estimateMaxTokens(
  wantCaption: boolean,
  extras: ExtraOutputs | undefined,
  imageCount: number,
  voiceCount: number = 1
): number {
  // A multi-voice call returns a full post per voice, so the caption and Threads
  // allowances multiply. Alt text does not — it describes the photographs, which
  // do not change with tone, so one shared set covers every voice.
  const voices = Math.max(1, voiceCount)
  let total = wantCaption ? TOKENS_CAPTION * voices : 0
  if (extras?.altText) total += Math.max(1, imageCount) * TOKENS_PER_ALT
  if (extras?.threadsPost) total += TOKENS_THREADS * voices
  return Math.min(TOKENS_MAX, Math.max(TOKENS_MIN, total))
}

/** JSON-schema fragments for the optional extra outputs, used by schema-capable providers. */
export function extraOutputProperties(
  extras: ExtraOutputs | undefined,
  imageCount: number,
  threadsBudget?: number
): Record<string, any> {
  if (!extras) return {}
  const props: Record<string, any> = {}

  if (extras.altText) {
    props.altText = {
      type: 'array',
      items: { type: 'string' },
      minItems: imageCount,
      maxItems: imageCount,
      description: `Instagram alt text, one entry per attached image file in order (${imageCount} total). Opens with a literal description of what is visible, about ${ALT_TEXT_DESCRIPTION_TARGET} characters, optionally followed by further true, searchable detail. A file that is a grid or collage of several frames is still one entry: name the layout and describe every frame in it. Hard maximum ${ALT_TEXT_MAX} characters. No "Image of" prefix, no hashtags.`,
    }
  }

  if (extras.threadsPost) {
    const max = threadsBudget ?? PLATFORMS.threads.captionMaxLength
    props.threadsPost = {
      type: 'string',
      description: `A standalone Threads post about the same photograph. STRICT maximum ${max} characters — a credits block is appended below it afterwards, so end on your last sentence and never include a credits line, a "Credits:" label, a placeholder like "[credits]", or trailing dots. Conversational, no hashtags, no title, no @mentions.`,
    }
  }

  return props
}

/** The title/caption/hashtags trio, as its own object so multi-voice can nest it. */
function captionProperties(captionBudget?: number): Record<string, any> {
  // Stating the target in the schema as well as the prompt matters for multi-voice:
  // asked for six captions at once the model rations its output and returns half-length
  // ones, and the schema description is the instruction it holds onto per key.
  const lengthNote = captionBudget ? ` Write roughly ${captionBudget} characters — this applies to this caption on its own.` : ''
  return {
    title: { type: 'string', description: 'A compelling title for the post' },
    caption: { type: 'string', description: `The full caption text for the social media post.${lengthNote}` },
    hashtags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Relevant hashtags without the # symbol',
    },
  }
}

/** Keys the extras occupy — used to keep them out of template placeholder fills. */
export const EXTRA_OUTPUT_KEYS = ['altText', 'threadsPost'] as const

/**
 * The full JSON schema for a generation request — every key the model must return.
 *
 * Both providers need this same shape, and it has to be enforced rather than merely
 * described: told in prose to return "exactly 10 strings", models routinely return
 * five and stop cleanly. Constrained decoding against `minItems`/`maxItems` is what
 * actually makes the count hold.
 */
export function buildOutputSchema(req: {
  templateLLMFields?: { key: string }[]
  wantCaption?: boolean
  extraOutputs?: ExtraOutputs
  imageCount: number
  threadsBudget?: number
  voices?: { key: string; description: string }[]
  captionBudget?: number
}): { type: 'object'; properties: Record<string, any>; required: string[] } {
  const extraProps = extraOutputProperties(req.extraOutputs, req.imageCount, req.threadsBudget)

  // Multi-voice: one nested object per voice, with alt text left at the top level.
  // Alt text describes the photographs and so is shared; the Threads post is copy
  // and rides along inside each voice.
  if (req.voices?.length && req.wantCaption !== false) {
    const { threadsPost, ...sharedExtras } = extraProps
    const properties: Record<string, any> = { ...sharedExtras }

    for (const voice of req.voices) {
      // Template mode fills placeholders instead of the fixed caption trio, but
      // nests the same way — one object per voice.
      const bodyProps = req.templateLLMFields
        ? Object.fromEntries(
            req.templateLLMFields.map((f) => [
              f.key,
              { type: 'string', description: `Value for the "${f.key}" placeholder` },
            ])
          )
        : captionProperties(req.captionBudget)
      const voiceProps = { ...bodyProps, ...(threadsPost ? { threadsPost } : {}) }
      properties[voice.key] = {
        type: 'object',
        description: `The post written in this voice: ${voice.description}`,
        properties: voiceProps,
        required: Object.keys(voiceProps),
      }
    }
    return { type: 'object', properties, required: Object.keys(properties) }
  }

  let captionProps: Record<string, any> = {}

  if (req.wantCaption !== false) {
    captionProps = req.templateLLMFields
      ? Object.fromEntries(
          req.templateLLMFields.map((f) => [
            f.key,
            { type: 'string', description: `Value for the "${f.key}" placeholder` },
          ])
        )
      : captionProperties()
  }

  const properties = { ...captionProps, ...extraProps }
  return { type: 'object', properties, required: Object.keys(properties) }
}

/**
 * The same schema, reduced to what Claude's structured outputs accept.
 *
 * The API rejects `maxItems`, any `minItems` above 1 and numeric bounds with a 400,
 * and wants `additionalProperties: false` on every object. Dropping the item counts
 * loses the hard per-image count Ollama gets, so the count stays in the alt text
 * description and `normalizeExtras` still pads or trims to one entry per image.
 */
export function toStrictSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(toStrictSchema)
  if (!schema || typeof schema !== 'object') return schema

  const out: Record<string, any> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (['maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'].includes(key)) continue
    if (key === 'minItems') {
      out.minItems = Math.min(1, Number(value) || 0)
      continue
    }
    if (key === 'properties') {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, any>).map(([k, v]) => [k, toStrictSchema(v)])
      )
      continue
    }
    out[key] = toStrictSchema(value)
  }
  if (out.type === 'object') out.additionalProperties = false
  return out
}

/**
 * Models routinely sign off a Threads post with a stand-in for the credits —
 * "[credits below]", a bare "Credits:", dot spacers, or an imitation of the real
 * block — even when told not to. The real block is appended afterwards, so any
 * such trailing lines are stripped here.
 */
const CREDITS_TRAILER_PATTERNS: RegExp[] = [
  /^[\s.·•—–-]*$/,                                       // blank, or dot/dash spacer lines
  /^[[({<].*[\])}>]$/,                                   // a whole-line placeholder: [credits], (credit block)
  /^(photo\s+)?credits?(\s+block)?\s*[:—–-]*\s*$/i,      // a bare "Credits:" label
  /^(credits?|@handles?|mentions?)\b.*\b(below|here|follow|to\s+be\s+added|go\s+here)\b.*$/i,
  /^(shot|photo(graph(ed)?)?|captured|produced|directed|creative\s+direction|in\s+frame|studio|agency|model|mua|makeup|hair|styl(ing|ed)|wardrobe|lighting|edit(ed|ing)?|retouch(ing|ed)?)\b[^\n]*[@[]/i,
]

export function stripCreditsTrailer(text: string): string {
  const lines = text.split('\n')
  let end = lines.length
  while (end > 0 && CREDITS_TRAILER_PATTERNS.some((re) => re.test(lines[end - 1].trim()))) {
    end--
  }
  const stripped = lines.slice(0, end).join('\n').trimEnd()
  // If it consumed everything, the heuristic misread real prose — keep the original
  return stripped || text.trim()
}

/**
 * Bring an alt text within Instagram's limit. The prompt allows the full 1000
 * characters, so a model can run past it — and Instagram silently cuts at the
 * limit, mid-word. Cut at the last full sentence instead, or failing that the
 * last word, marked with an ellipsis.
 */
export function clampAltText(text: string, max: number = ALT_TEXT_MAX): string {
  if (text.length <= max) return text
  // One past the limit, so a sentence ending exactly at the limit still counts
  const window = text.slice(0, max + 1)
  const sentenceEnd = Math.max(...['. ', '! ', '? ', '.\n', '!\n', '?\n'].map((p) => window.lastIndexOf(p)))
  if (sentenceEnd >= max / 2) return text.slice(0, sentenceEnd + 1)
  const space = text.lastIndexOf(' ', max - 1)
  return text.slice(0, space > 0 ? space : max - 1).trimEnd() + '…'
}

/**
 * Coerce whatever the model returned into the shapes we expect.
 * Local models ignore schemas, so alt text can come back as a bare string,
 * a short array, or an over-long one — all normalized to exactly imageCount entries.
 */
export function normalizeExtras(
  input: any,
  extras: ExtraOutputs | undefined,
  imageCount: number
): { altText?: string[]; threadsPost?: string } {
  const out: { altText?: string[]; threadsPost?: string } = {}
  if (!input || typeof input !== 'object') return out

  if (extras?.altText) {
    const raw = input.altText
    let list: string[]
    if (Array.isArray(raw)) {
      list = raw.map((v) => (typeof v === 'string' ? v.trim() : ''))
    } else if (typeof raw === 'string' && raw.trim()) {
      list = [raw.trim()]
    } else {
      list = []
    }
    // Pad short / truncate long so the array always lines up with the carousel
    const sized = Array.from({ length: imageCount }, (_, i) => clampAltText(list[i] || ''))
    if (sized.some((s) => s)) out.altText = sized
  }

  if (extras?.threadsPost) {
    const raw = input.threadsPost
    if (typeof raw === 'string' && raw.trim()) out.threadsPost = stripCreditsTrailer(raw.trim())
  }

  return out
}

/**
 * Pull each voice's post out of a multi-voice response.
 *
 * A voice whose key is missing is left out rather than filled with blanks — the
 * caller reports which ones failed, so a short response is visible instead of
 * quietly showing four variants where six were asked for.
 */
export function normalizeVoiceOutputs(
  input: any,
  voices: { key: string }[] | undefined,
  templateKeys?: string[]
): { voiceOutputs?: Record<string, VoiceOutput> } {
  if (!voices?.length || !input || typeof input !== 'object') return {}

  const out: Record<string, VoiceOutput> = {}
  for (const { key } of voices) {
    const raw = input[key]
    if (!raw || typeof raw !== 'object') continue

    const threads =
      typeof raw.threadsPost === 'string' && raw.threadsPost.trim()
        ? { threadsPost: stripCreditsTrailer(raw.threadsPost.trim()) }
        : {}

    if (templateKeys) {
      const fills: Record<string, string> = {}
      for (const k of templateKeys) {
        if ((EXTRA_OUTPUT_KEYS as readonly string[]).includes(k)) continue
        fills[k] = String(raw[k] ?? '')
      }
      // A voice that filled nothing is a miss, not an empty post
      if (!Object.values(fills).some((v) => v.trim())) continue
      out[key] = { title: '', caption: '', hashtags: [], llmFills: fills, ...threads }
      continue
    }

    const caption = typeof raw.caption === 'string' ? raw.caption.trim() : ''
    if (!caption) continue

    out[key] = {
      title: typeof raw.title === 'string' ? raw.title.trim() : '',
      caption,
      hashtags: Array.isArray(raw.hashtags)
        ? raw.hashtags.map((h: unknown) => String(h).replace(/^#/, ''))
        : [],
      ...threads,
    }
  }

  return Object.keys(out).length ? { voiceOutputs: out } : {}
}
