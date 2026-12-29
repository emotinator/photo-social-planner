import { signal } from '@preact/signals'
import type { Draft, DraftImage, ProviderConfig, PlatformId, GenerateResponse, GenerationStats, PostTemplate, SnippetSet, CaptionVoice } from '../types'

export type TabId = 'images' | 'generate' | 'templates' | 'deliver' | 'plan' | 'settings'

// UI state
export const activeTab = signal<TabId>('images')
export const theme = signal<'dark' | 'light'>(
  (localStorage.getItem('psp-theme') as 'dark' | 'light') || 'dark'
)

// Apply theme on change
const applyTheme = (t: 'dark' | 'light') => {
  document.documentElement.setAttribute('data-theme', t === 'light' ? 'light' : '')
  localStorage.setItem('psp-theme', t)
}
applyTheme(theme.value)

export const toggleTheme = () => {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
  applyTheme(theme.value)
}

export const setTheme = (t: 'dark' | 'light') => {
  theme.value = t
  applyTheme(t)
}

// Caption & title length controls
export type CaptionLength = 0.5 | 1 | 2 | 3 | 0  // 0 = no limit
export type TitleLength = 1 | 2 | 4 | 6 | 8 | 0    // word count, 0 = no limit
export const captionLength = signal<CaptionLength>(1)
export const titleLength = signal<TitleLength>(6)

// Current draft workspace
export const currentImages = signal<DraftImage[]>([])
export const currentNotes = signal('')
export const currentPlatform = signal<PlatformId>('instagram')
export const previewIndex = signal(0)

// Flag to distinguish internal reorder drags from external file drops
export const isReorderDrag = signal(false)

// Generation state
export const isGenerating = signal(false)
export const generationError = signal<string | null>(null)
export const generationResult = signal<GenerateResponse | null>(null)
// Kept after the run finishes — the point is to look at it once the spinner is gone
export const generationStats = signal<GenerationStats | null>(null)

// Editable result fields (post-generation)
export const editTitle = signal('')
export const editCaption = signal('')
export const editHashtags = signal<string[]>([])

// ── Outputs (all opt-in, generated in a single call; at least one required) ──
export const enableCaption = signal(true)
export const enableAltText = signal(false)
export const enableThreadsPost = signal(false)

/** One alt text per image, index-aligned with currentImages */
export const editAltText = signal<string[]>([])
/**
 * Images cropped after their alt text was written. The description may no longer
 * match what is in the frame, so it is flagged until regenerated or edited by hand.
 */
export const staleAltImageIds = signal<string[]>([])
export const editThreadsPost = signal('')

/**
 * Credits appended below every Threads post. Its length is reserved out of the
 * platform limit so the generated text leaves room for it.
 */
export const DEFAULT_THREADS_CREDITS = `.
.
.
.
In Frame @
Agency @
Shot by @elmererana.portraits
Produced by @formodele
Studio @_studioyyc`

export const threadsCredits = signal<string>(
  localStorage.getItem('psp-threads-credits') ?? DEFAULT_THREADS_CREDITS
)

// Template state
export const allTemplates = signal<PostTemplate[]>([])
export const allSnippetSets = signal<SnippetSet[]>([])
export const selectedTemplateId = signal<string | null>(null) // null = classic mode
export const snippetSelections = signal<Record<string, string>>({})
export const snippetLLMContext = signal<Record<string, boolean>>({})
export const assembledPost = signal('')

// Caption voice state
export const allCaptionVoices = signal<CaptionVoice[]>([])
export const selectedVoiceIds = signal<string[]>([])   // multi-select
/** Everything one voice produced — `text` is the caption (classic) or assembled post (template) */
export interface VoiceVariant {
  text: string
  altText?: string[]
  threadsPost?: string
  /** Classic mode: this voice's own title and hashtags */
  title?: string
  hashtags?: string[]
  /** Template mode: this voice's placeholder values, saved with the draft */
  llmFills?: Record<string, string>
}
export const voiceVariants = signal<Record<string, VoiceVariant>>({})  // voiceId -> that voice's outputs
export const chosenVoiceId = signal<string | null>(null)  // which variant user picked

// Provider state
export const selectedProvider = signal('ollama')
export const selectedModel = signal('')
export const availableModels = signal<{ id: string; name: string }[]>([])

// Provider configs
export const providerConfigs = signal<Record<string, ProviderConfig>>({
  ollama: {
    id: 'ollama',
    enabled: true,
    baseUrl: 'http://localhost:11434',
    defaultModel: 'gemma4',
  },
  anthropic: {
    id: 'anthropic',
    enabled: true,
    apiKey: '',
    defaultModel: 'claude-sonnet-4-20250514',
  },
})

// Plan (saved drafts)
export const savedDrafts = signal<Draft[]>([])
export const editingDraftId = signal<string | null>(null)
// When set, the Plan list scrolls the matching draft into view (requested from the grid preview)
export const scrollToPlanDraftId = signal<string | null>(null)

// Toast
export interface ToastMsg {
  id: string
  message: string
  type: 'info' | 'success' | 'error'
}
export const toasts = signal<ToastMsg[]>([])

export const showToast = (message: string, type: ToastMsg['type'] = 'info') => {
  const id = crypto.randomUUID()
  toasts.value = [...toasts.value, { id, message, type }]
  setTimeout(() => {
    toasts.value = toasts.value.filter((t: ToastMsg) => t.id !== id)
  }, 3000)
}

// ── Persist & restore settings from localStorage ──
import { effect } from '@preact/signals'

/**
 * Merge provider settings from elsewhere (an imported bundle) into the live ones.
 * An API key is a secret of this machine: a bundle never carries one, and an old
 * bundle that does cannot replace the key already set here — only fill an empty one.
 */
export function mergeProviderConfigs(incoming: Record<string, Partial<ProviderConfig>>) {
  const next = { ...providerConfigs.value }
  for (const [id, cfg] of Object.entries(incoming)) {
    if (!cfg || typeof cfg !== 'object') continue
    const local = next[id]
    const { apiKey, ...rest } = cfg
    next[id] = { ...local, ...rest, id, enabled: rest.enabled ?? local?.enabled ?? true, apiKey: local?.apiKey || apiKey || '' }
  }
  providerConfigs.value = next
}

/** Apply saved generation settings to the live signals (startup, and bundle import) */
export function applyGenerationSettings(s: Record<string, any>) {
  if (!s || typeof s !== 'object') return
  if (s.provider) selectedProvider.value = s.provider
  if (s.model) selectedModel.value = s.model
  if (s.platform) currentPlatform.value = s.platform
  if (s.captionLength !== undefined) captionLength.value = s.captionLength
  if (s.titleLength !== undefined) titleLength.value = s.titleLength
  if (s.templateId !== undefined) selectedTemplateId.value = s.templateId
  if (s.enableCaption !== undefined) enableCaption.value = !!s.enableCaption
  if (s.enableAltText !== undefined) enableAltText.value = !!s.enableAltText
  if (s.enableThreadsPost !== undefined) enableThreadsPost.value = !!s.enableThreadsPost
}

// Provider configs
const savedConfigs = localStorage.getItem('psp-providers')
if (savedConfigs) {
  try {
    const parsed = JSON.parse(savedConfigs)
    providerConfigs.value = { ...providerConfigs.value, ...parsed }
  } catch {}
}
effect(() => {
  localStorage.setItem('psp-providers', JSON.stringify(providerConfigs.value))
})

// Restore last-used generation settings
const savedSettings = localStorage.getItem('psp-gen-settings')
if (savedSettings) {
  try {
    applyGenerationSettings(JSON.parse(savedSettings))
  } catch {}
}

// Threads credits block
effect(() => {
  localStorage.setItem('psp-threads-credits', threadsCredits.value)
})

// Auto-save generation settings
effect(() => {
  localStorage.setItem('psp-gen-settings', JSON.stringify({
    provider: selectedProvider.value,
    model: selectedModel.value,
    platform: currentPlatform.value,
    captionLength: captionLength.value,
    titleLength: titleLength.value,
    templateId: selectedTemplateId.value,
    enableCaption: enableCaption.value,
    enableAltText: enableAltText.value,
    enableThreadsPost: enableThreadsPost.value,
  }))
})
