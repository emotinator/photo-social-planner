import { useEffect, useCallback } from 'preact/hooks'
import {
  selectedProvider, selectedModel, availableModels,
  currentImages, currentNotes, currentPlatform, previewIndex,
  isGenerating, generationError, generationResult, generationStats,
  editTitle, editCaption, editHashtags,
  showToast, editingDraftId,
  allTemplates, allSnippetSets, selectedTemplateId,
  snippetSelections, snippetLLMContext, assembledPost,
  allCaptionVoices, selectedVoiceIds, voiceVariants, chosenVoiceId,
  captionLength, titleLength,
  enableCaption, enableAltText, enableThreadsPost, editAltText, editThreadsPost, threadsCredits, staleAltImageIds,
  type CaptionLength, type TitleLength, type VoiceVariant,
} from '../../store'
import type { CallTimings, GenerateRequest, GenerateResponse, VoiceOutput } from '../../types'
import { getProvider, getAllProviders } from '../../providers/registry'
import { GenerationStatsLine } from '../shared/GenerationStatsLine'
import { resizeForLLM, loadAllCaptionVoices, loadDraftsMeta } from '../../store/storage'
import { buildSystemPrompt, buildUserPrompt, buildTemplateSystemPrompt, buildMultiVoiceSystemPrompt, buildMultiVoiceTemplateSystemPrompt, getLengthSpec, calcCaptionBudget, getTitleSpec, calcThreadsBudget } from '../../utils/prompts'
import { buildRepetitionContext } from '../../utils/repetition'
import { resolveTitleClashes } from '../../utils/retitle'
import { pickTitleLanguages } from '../../utils/titleLanguage'
import { buildVoiceKeys } from '../../utils/voiceKeys'
import { extractLLMFields, extractUserFields, assembleTemplate, staticTextLength } from '../../utils/templateParser'
import { useState, useEffect as useEffectAlias } from 'preact/hooks'
import type { PostTemplate, SnippetSet, CaptionVoice, DraftImage } from '../../types'
import { PLATFORMS, ALT_TEXT_MAX, ALT_TEXT_DESCRIPTION_TARGET } from '../../types'

/**
 * Copy a result's extra outputs into the editable fields (used on generate and on
 * voice switch). The credits block is appended here so the Threads field holds the
 * complete post — the credits and their @handles are then editable like any other text.
 */
function applyVariantExtras(src: { altText?: string[]; threadsPost?: string }) {
  if (src.altText) editAltText.value = src.altText
  if (src.threadsPost !== undefined) {
    const credits = threadsCredits.value.trim()
    editThreadsPost.value = credits ? `${src.threadsPost}\n${credits}` : src.threadsPost
  }
}

export function GenerateTab() {
  const provider = selectedProvider.value
  const model = selectedModel.value
  const models = availableModels.value
  const images = currentImages.value
  const generating = isGenerating.value
  const stats = generationStats.value
  const error = generationError.value
  const [newHashtag, setNewHashtag] = useState('')
  const [outputTab, setOutputTab] = useState<'post' | 'alt' | 'threads'>('post')

  // Thumbnails for the alt text list, so each description sits next to the image it
  // belongs to — the same pairing the Deliver tab shows
  const [altThumbs, setAltThumbs] = useState<Record<string, string>>({})
  useEffect(() => {
    const urls: Record<string, string> = {}
    for (const img of images as DraftImage[]) {
      urls[img.id] = URL.createObjectURL(img.thumbnail || img.blob)
    }
    setAltThumbs(urls)
    return () => Object.values(urls).forEach(URL.revokeObjectURL)
  }, [images])

  // ── Outputs ──
  // The caption is one output among three rather than an assumed baseline, so an
  // alt-text-only run is a first-class thing to ask for. At least one is required.
  const wantCaption = enableCaption.value
  const wantAltText = enableAltText.value
  const wantThreadsPost = enableThreadsPost.value && currentPlatform.value !== 'threads'
  const hasAnyOutput = wantCaption || wantAltText || wantThreadsPost

  const templates = allTemplates.value
  const snippetSets = allSnippetSets.value
  const templateId = selectedTemplateId.value
  const activeTemplate = templateId ? templates.find((t: PostTemplate) => t.id === templateId) : null
  const userFields = activeTemplate ? extractUserFields(activeTemplate.body) : []
  // Templates only shape the caption — with it off there is nothing to fill
  const isTemplateMode = !!activeTemplate && wantCaption

  const capLen = captionLength.value
  const titLen = titleLength.value
  const templateStatic = activeTemplate ? staticTextLength(activeTemplate.body) : 0
  const { budget, platformMax } = calcCaptionBudget(currentPlatform.value, capLen, templateStatic)

  // Whether a caption exists — gates the Post tab specifically
  const hasResult = !!(editCaption.value || assembledPost.value)
  const isEditing = !!editingDraftId.value

  // ── Output tabs ──
  // Only the outputs that actually got generated are offered. Warnings live on the
  // tab badges so an over-limit post isn't hidden behind an unselected tab.
  const altList = editAltText.value.slice(0, images.length)
  const hasAlt = altList.some((t: string) => t)
  const hasThreads = !!editThreadsPost.value
  const threadsOver = editThreadsPost.value.length > PLATFORMS.threads.captionMaxLength
  const altOver = altList.some((t: string) => t.length > ALT_TEXT_MAX)

  const outputTabs = [
    hasResult && { id: 'post' as const, label: isTemplateMode ? 'Assembled' : 'Post' },
    hasAlt && {
      id: 'alt' as const,
      label: 'Alt Text',
      badge: String(altList.filter((t: string) => t).length),
      warn: altOver,
    },
    hasThreads && {
      id: 'threads' as const,
      label: 'Threads',
      badge: String(editThreadsPost.value.length),
      warn: threadsOver,
    },
  ].filter(Boolean) as { id: 'post' | 'alt' | 'threads'; label: string; badge?: string; warn?: boolean }[]

  // Fall back to the first available tab if the selected one no longer exists
  const activeOutput = outputTabs.some((t) => t.id === outputTab)
    ? outputTab
    : outputTabs[0]?.id ?? 'post'
  const showOutputTabs = outputTabs.length > 1

  // While editing a saved draft, an unticked output the draft already has is left
  // alone by the next run — say so under its checkbox.
  const keptNote = (kept: boolean, fallback: string) =>
    kept ? <span style={{ color: 'var(--accent)' }}>Kept from the draft — this run won't touch it</span> : fallback

  // Any generated content at all — an alt-text-only run still needs a way to clear
  const hasAnyResult = outputTabs.length > 0

  const handleNewPost = useCallback(() => {
    currentImages.value = []
    previewIndex.value = 0
    currentNotes.value = ''
    editTitle.value = ''
    editCaption.value = ''
    editHashtags.value = []
    editAltText.value = []
    staleAltImageIds.value = []
    editThreadsPost.value = ''
    assembledPost.value = ''
    generationResult.value = null
    generationError.value = null
    voiceVariants.value = {}
    chosenVoiceId.value = null
    editingDraftId.value = null
    snippetSelections.value = {}
    snippetLLMContext.value = {}
    showToast('Workspace cleared', 'info')
  }, [])

  const voices = allCaptionVoices.value
  const selVoiceIds = selectedVoiceIds.value
  const variants = voiceVariants.value
  const pickedVoice = chosenVoiceId.value

  // Load voices on mount
  useEffectAlias(() => {
    loadAllCaptionVoices().then((v) => { allCaptionVoices.value = v })
  }, [])

  // Load models when provider changes
  useEffect(() => {
    const p = getProvider(provider)
    if (!p) return
    p.listModels().then((m) => {
      availableModels.value = m.map((x) => ({ id: x.id, name: x.name }))
      if (m.length > 0 && !m.find((x) => x.id === selectedModel.value)) {
        selectedModel.value = m[0].id
      }
    })
  }, [provider])

  const handleGenerate = useCallback(async () => {
    if (images.length === 0) {
      showToast('Add images first', 'error')
      return
    }

    if (!hasAnyOutput) {
      showToast('Pick at least one output to generate', 'error')
      return
    }

    const p = getProvider(provider)
    if (!p) {
      showToast('Select a provider', 'error')
      return
    }

    isGenerating.value = true
    generationError.value = null
    generationStats.value = null
    voiceVariants.value = {}
    chosenVoiceId.value = null

    // A run is one to N provider calls — one per voice when variants are on —
    // and the resize pass in front of them. Collect each so a slow run can be
    // read apart afterwards instead of guessed at.
    const callTimings: CallTimings[] = []
    const prepStartedAt = performance.now()
    let prepMs = 0

    try {
      const resized = await Promise.all(images.map((img: { blob: Blob }) => resizeForLLM(img.blob)))
      prepMs = performance.now() - prepStartedAt

      const timedGenerate = async (genReq: GenerateRequest) => {
        const r = await p.generate(genReq)
        if (r.timings) callTimings.push(r.timings)
        return r
      }
      const platform = currentPlatform.value
      const llmSnippets = isTemplateMode
        ? Object.fromEntries(Object.entries(snippetSelections.value).filter(([k]) => snippetLLMContext.value[k]))
        : undefined
      // Load planned-post metadata fresh (no image blobs) so repetition context
      // reflects the current queue even if the Plan tab was never opened.
      const draftsMeta = (await loadDraftsMeta()).filter((d) => d.id !== editingDraftId.value)
      // Template bodies and snippet options recur in every assembled post by design;
      // handing them over keeps them out of the "overused words" count. Every tab
      // stays mounted, so the Templates tab has already loaded both lists.
      const boilerplate = [
        ...allTemplates.value.map((t: PostTemplate) => t.body),
        ...allSnippetSets.value.flatMap((s: SnippetSet) => s.options),
      ].join(' ')
      const repetition = buildRepetitionContext(draftsMeta, boilerplate)

      // Determine which voices to generate for
      const activeVoices = selVoiceIds
        .map((id: string) => voices.find((v: CaptionVoice) => v.id === id))
        .filter(Boolean) as CaptionVoice[]
      const hasMultipleVoices = activeVoices.length > 1

      // Roughly one title in six goes out in another language. Only runs that write
      // a title take part: no caption means no title, and a template may have none.
      const writesTitle = wantCaption && (!isTemplateMode || !!activeTemplate && extractLLMFields(activeTemplate.body).some((k) => k.toLowerCase() === 'title'))
      const titleLanguages = writesTitle
        ? pickTitleLanguages(hasMultipleVoices ? buildVoiceKeys(activeVoices).map((v) => v.key) : [''])
        : {}
      const userPrompt = buildUserPrompt(currentNotes.value, images.length, llmSnippets, repetition, titleLanguages)

      const capLenVal = captionLength.value
      const titLenVal = titleLength.value
      const tmplStatic = activeTemplate ? staticTextLength(activeTemplate.body) : 0

      // Every output rides along in the same call. A separate Threads post is
      // meaningless when the post itself is already for Threads.
      const wantAlt = wantAltText
      const wantThreads = wantThreadsPost
      const extraOutputs = wantAlt || wantThreads
        ? { altText: wantAlt, threadsPost: wantThreads }
        : undefined
      const imageCount = images.length
      // Reserve the credits block out of the Threads limit before asking for text
      const threadsBudget = calcThreadsBudget(threadsCredits.value)

      // On a fresh workspace, clear every output so a run with a box unticked
      // doesn't leave stale text on screen — or silently save it onto a new draft.
      // While editing a saved draft the unticked outputs are that draft's own, so a
      // run replaces only what it was asked for: adding a Threads post must not wipe
      // the caption already planned.
      const keepUnrequested = !!editingDraftId.value
      if (wantAlt || !keepUnrequested) {
        editAltText.value = []
        staleAltImageIds.value = []
      }
      if (wantThreads || !keepUnrequested) editThreadsPost.value = ''

      // The prompt asks the model to stay clear of titles already used, but a few
      // still come back echoing one. Each generated title is checked here, and the
      // ones that collide get a single text-only retry — no images, so it is quick.
      // `titleKey` is the template placeholder holding the title; classic mode has
      // a real `title` field instead.
      const titleNotes = { retitled: 0, unresolved: [] as string[] }
      const settleTitles = async (result: GenerateResponse, titleKey?: string) => {
        const targets: Record<string, GenerateResponse | VoiceOutput> = result.voiceOutputs ?? { title: result }
        const read = (o: GenerateResponse | VoiceOutput) =>
          titleKey
            ? {
                title: o.llmFills?.[titleKey] || '',
                caption: Object.entries(o.llmFills || {}).filter(([k]) => k !== titleKey).map(([, v]) => v).join('\n'),
              }
            : { title: o.title, caption: o.caption }

        const candidates = Object.entries(targets)
          .map(([id, o]) => ({ id, ...read(o) }))
          .filter((c) => c.title.trim())

        const { replacements, unresolved } = await resolveTitleClashes(candidates, repetition, titLenVal, async (systemPrompt, retitlePrompt, keys) => {
          const r = await timedGenerate({
            model, images: [], systemPrompt, userPrompt: retitlePrompt, platform,
            templateLLMFields: keys.map((key) => ({ key })), imageCount: 0,
          })
          return r.llmFills || {}
        })

        for (const [id, title] of Object.entries(replacements)) {
          const o = targets[id]
          if (titleKey) {
            if (o.llmFills) o.llmFills[titleKey] = title
          } else {
            o.title = title
          }
        }
        titleNotes.retitled += Object.keys(replacements).length
        titleNotes.unresolved.push(...unresolved.map((u) => `"${u.title}" echoes "${u.clash.with}"`))
      }

      if (!wantCaption) {
        // Extras only — no caption means no template to fill and nothing for a
        // voice to shape, so this is always a single call.
        const systemPrompt = buildSystemPrompt(platform, undefined, capLenVal, titLenVal, extraOutputs, imageCount, threadsBudget, false)
        const result = await timedGenerate({ model, images: resized, systemPrompt, userPrompt, platform, wantCaption: false, extraOutputs, imageCount, threadsBudget: threadsBudget.budget })
        generationResult.value = result
        applyVariantExtras(result)
        if (!keepUnrequested) {
          editTitle.value = ''
          editCaption.value = ''
          editHashtags.value = []
          assembledPost.value = ''
        }
      } else if (isTemplateMode && activeTemplate) {
        // Template mode
        const llmFieldKeys = extractLLMFields(activeTemplate.body)
        const llmFields = llmFieldKeys.map((key) => ({ key }))
        const titleKey = llmFieldKeys.find((key) => key.toLowerCase() === 'title')

        if (hasMultipleVoices) {
          // One call for every voice, same as classic mode — the placeholder fills
          // nest under the voice keys instead of the caption trio.
          const voiceKeys = buildVoiceKeys(activeVoices)
          const systemPrompt = buildMultiVoiceTemplateSystemPrompt(platform, llmFields, voiceKeys, capLenVal, titLenVal, tmplStatic, extraOutputs, imageCount, threadsBudget)
          const result = await timedGenerate({
            model, images: resized, systemPrompt, userPrompt, platform, templateLLMFields: llmFields,
            extraOutputs, imageCount, threadsBudget: threadsBudget.budget,
            voices: voiceKeys.map((v) => ({ key: v.key, description: v.description })),
            captionBudget: calcCaptionBudget(platform, capLenVal, tmplStatic).budget,
          })
          if (titleKey) await settleTitles(result, titleKey)

          const newVariants: Record<string, VoiceVariant> = {}
          const missing: string[] = []
          for (const voice of voiceKeys) {
            const out = result.voiceOutputs?.[voice.key]
            if (!out) {
              missing.push(voice.name)
              continue
            }
            newVariants[voice.id] = {
              text: assembleTemplate(activeTemplate.body, out.llmFills || {}, snippetSelections.value),
              altText: result.altText,
              threadsPost: out.threadsPost,
              llmFills: out.llmFills,
            }
          }

          if (!Object.keys(newVariants).length) {
            throw new Error('No voice variants came back — try again, or reduce the number of voices')
          }

          voiceVariants.value = newVariants
          const firstId = voiceKeys.find((v) => newVariants[v.id])!.id
          chosenVoiceId.value = firstId
          assembledPost.value = newVariants[firstId].text
          applyVariantExtras(newVariants[firstId])
          generationResult.value = result

          if (missing.length) {
            showToast(`No fills came back for ${missing.join(', ')} — regenerate to fill ${missing.length === 1 ? 'it' : 'them'} in`, 'error')
          }
        } else {
          // Single voice or no voice
          const voiceDesc = activeVoices.length === 1 ? activeVoices[0].description : undefined
          const systemPrompt = buildTemplateSystemPrompt(platform, llmFields, voiceDesc, capLenVal, titLenVal, tmplStatic, extraOutputs, imageCount, threadsBudget)
          const result = await timedGenerate({ model, images: resized, systemPrompt, userPrompt, platform, templateLLMFields: llmFields, extraOutputs, imageCount, threadsBudget: threadsBudget.budget })
          if (titleKey) await settleTitles(result, titleKey)
          generationResult.value = result
          const fills = result.llmFills || {}
          assembledPost.value = assembleTemplate(activeTemplate.body, fills, snippetSelections.value)
          applyVariantExtras(result)
        }

        editTitle.value = ''
        editCaption.value = ''
        editHashtags.value = []
      } else {
        // Classic mode
        if (hasMultipleVoices) {
          // Every voice in one call. Sending the images once instead of once per
          // voice is most of the run: on 26b with ten images, prefill was 8.3s of
          // each ~15s call, paid six times over.
          const voiceKeys = buildVoiceKeys(activeVoices)
          const systemPrompt = buildMultiVoiceSystemPrompt(platform, voiceKeys, capLenVal, titLenVal, extraOutputs, imageCount, threadsBudget)
          const result = await timedGenerate({
            model, images: resized, systemPrompt, userPrompt, platform, extraOutputs, imageCount,
            threadsBudget: threadsBudget.budget,
            voices: voiceKeys.map((v) => ({ key: v.key, description: v.description })),
            captionBudget: calcCaptionBudget(platform, capLenVal).budget,
          })
          await settleTitles(result)

          // Alt text is shared across the voices; only the copy differs.
          const newVariants: Record<string, VoiceVariant> = {}
          const missing: string[] = []
          for (const voice of voiceKeys) {
            const out = result.voiceOutputs?.[voice.key]
            if (!out) {
              missing.push(voice.name)
              continue
            }
            newVariants[voice.id] = {
              text: out.caption,
              altText: result.altText,
              threadsPost: out.threadsPost,
              title: out.title,
              hashtags: out.hashtags,
            }
          }

          generationResult.value = result
          assembledPost.value = ''

          if (!Object.keys(newVariants).length) {
            throw new Error('No voice variants came back — try again, or reduce the number of voices')
          }

          voiceVariants.value = newVariants
          const firstId = voiceKeys.find((v) => newVariants[v.id])!.id
          chosenVoiceId.value = firstId
          editCaption.value = newVariants[firstId].text
          applyVariantExtras(newVariants[firstId])
          editTitle.value = newVariants[firstId].title || ''
          editHashtags.value = newVariants[firstId].hashtags || []

          if (missing.length) {
            showToast(`No caption came back for ${missing.join(', ')} — regenerate to fill ${missing.length === 1 ? 'it' : 'them'} in`, 'error')
          }
        } else {
          const voiceDesc = activeVoices.length === 1 ? activeVoices[0].description : undefined
          const systemPrompt = buildSystemPrompt(platform, voiceDesc, capLenVal, titLenVal, extraOutputs, imageCount, threadsBudget)
          const result = await timedGenerate({ model, images: resized, systemPrompt, userPrompt, platform, extraOutputs, imageCount, threadsBudget: threadsBudget.budget })
          await settleTitles(result)
          generationResult.value = result
          editTitle.value = result.title
          editCaption.value = result.caption
          editHashtags.value = result.hashtags
          applyVariantExtras(result)
          assembledPost.value = ''
        }
      }

      // The schema constrains the count, but a model can still hand back blanks.
      // Say so rather than leaving silently empty slots to be discovered later.
      if (wantAlt) {
        const filled = editAltText.value.filter((t: string) => t.trim()).length
        if (filled < imageCount) {
          showToast(`Only ${filled} of ${imageCount} alt texts came back — regenerate or fill the gaps`, 'error')
          return   // results stay on screen; the `finally` clears the spinner
        }
      }

      // Count what actually came back, not what was asked for — a short multi-voice
      // response already warned about the gap and must not then claim all six.
      const voiceCount = hasMultipleVoices
        ? Object.keys(voiceVariants.value).length
        : activeVoices.length
      if (!wantCaption) {
        const made = [wantAlt && 'alt text', wantThreads && 'Threads post'].filter(Boolean).join(' + ')
        showToast(`Generated ${made}!`, 'success')
      } else {
        showToast(voiceCount > 1 ? `Generated ${voiceCount} voice variants!` : 'Draft generated!', 'success')
      }

      // Say what the title check did — a silent swap would be hard to evaluate
      if (titleNotes.retitled) {
        showToast(`Re-titled ${titleNotes.retitled} — ${titleNotes.retitled === 1 ? 'it' : 'they'} echoed an earlier title`, 'info')
      }
      if (titleNotes.unresolved.length) {
        showToast(`Title ${titleNotes.unresolved[0]} — worth a manual tweak`, 'info')
      }
    } catch (e: any) {
      generationError.value = e.message || 'Generation failed'
      showToast(e.message || 'Generation failed', 'error')
    } finally {
      isGenerating.value = false
      if (prepMs || callTimings.length) {
        generationStats.value = { model, imageCount: images.length, prepMs, calls: callTimings }
      }
    }
  }, [provider, model, images, isTemplateMode, activeTemplate, selVoiceIds, voices, wantCaption, wantAltText, wantThreadsPost, hasAnyOutput])

  // ── Regenerate one slide's alt text ──
  // After a crop, or to repair one bad description, without re-running the whole
  // post: one alt-only call with just that image.
  const [regenAltId, setRegenAltId] = useState<string | null>(null)
  const regenerateAlt = async (img: DraftImage) => {
    const p = getProvider(provider)
    if (!p || !model) {
      showToast('Select a provider and model first', 'error')
      return
    }
    setRegenAltId(img.id)
    try {
      const platform = currentPlatform.value
      const extras = { altText: true }
      const result = await p.generate({
        model,
        images: [await resizeForLLM(img.blob)],
        systemPrompt: buildSystemPrompt(platform, undefined, captionLength.value, titleLength.value, extras, 1, undefined, false),
        userPrompt: buildUserPrompt(currentNotes.value, 1),
        platform,
        wantCaption: false,
        extraOutputs: extras,
        imageCount: 1,
      })
      const text = result.altText?.[0]?.trim()
      if (!text) throw new Error('No alt text came back — try again')

      // The images may have been reordered while the call ran: write by id
      const index = currentImages.value.findIndex((x: DraftImage) => x.id === img.id)
      if (index < 0) return
      const next = Array.from({ length: currentImages.value.length }, (_, k) => editAltText.value[k] ?? '')
      next[index] = text
      editAltText.value = next
      staleAltImageIds.value = staleAltImageIds.value.filter((id: string) => id !== img.id)
      showToast(`Alt text rewritten for ${img.filename}`, 'success')
    } catch (e: any) {
      showToast(e.message || 'Alt text generation failed', 'error')
    } finally {
      setRegenAltId(null)
    }
  }

  const addHashtag = () => {
    const tag = newHashtag.trim().replace(/^#/, '')
    if (tag && !editHashtags.value.includes(tag)) {
      editHashtags.value = [...editHashtags.value as string[], tag]
      setNewHashtag('')
    }
  }

  const removeHashtag = (tag: string) => {
    editHashtags.value = editHashtags.value.filter((h: string) => h !== tag)
  }

  return (
    <>
      {/* New Post button — shown when workspace has generated content */}
      {hasAnyResult && (
        <div class="section">
          <button class="btn btn-ghost btn-full" onClick={handleNewPost}>
            <span class="material-symbols-outlined" style={{ fontSize: '16px' }}>add_circle</span>
            New Post
          </button>
          {isEditing && (
            <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", textAlign: 'center', marginTop: '4px' }}>
              Editing saved draft &middot; go to Plan tab to save
            </div>
          )}
        </div>
      )}

      <div class="section">
        <div class="section-label">Provider</div>
        <div class="field-row">
          <select
            value={provider}
            onChange={(e) => (selectedProvider.value = (e.target as HTMLSelectElement).value)}
          >
            {getAllProviders().map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">Model</div>
          <select
            value={model}
            onChange={(e) => (selectedModel.value = (e.target as HTMLSelectElement).value)}
          >
            {models.length === 0 && <option value="">No models available</option>}
            {models.map((m: { id: string; name: string }) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </div>

        <div class="field-row">
          <div class="field-label">Platform</div>
          <select
            value={currentPlatform.value}
            onChange={(e) => (currentPlatform.value = (e.target as HTMLSelectElement).value as any)}
          >
            <option value="instagram">Instagram</option>
            <option value="threads" disabled>Threads (coming soon)</option>
            <option value="linkedin" disabled>LinkedIn (coming soon)</option>
          </select>
        </div>

        <div class="field-row" style={{ display: wantCaption ? undefined : 'none' }}>
          <div class="field-label">Template</div>
          <select
            value={templateId || ''}
            onChange={(e) => {
              const val = (e.target as HTMLSelectElement).value
              selectedTemplateId.value = val || null
              snippetSelections.value = {}
              snippetLLMContext.value = {}
              assembledPost.value = ''
            }}
          >
            <option value="">None (classic mode)</option>
            {templates.map((t: PostTemplate) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>
      </div>

      {/* ── Length Controls ── (caption-only, hidden when it isn't being generated) */}
      {wantCaption && (
      <div class="section">
        <div class="section-label">Content Length</div>

        {/* Title length */}
        <div class="length-control">
          <div class="length-header">
            <span class="length-label">Title</span>
            <span class="length-value">{getTitleSpec(titLen).label}</span>
          </div>
          <div class="length-slider-row">
            <input
              type="range"
              class="length-slider"
              min="0"
              max="5"
              step="1"
              value={[1, 2, 4, 6, 8, 0].indexOf(titLen)}
              onInput={(e) => {
                const steps: TitleLength[] = [1, 2, 4, 6, 8, 0]
                titleLength.value = steps[parseInt((e.target as HTMLInputElement).value)]
              }}
            />
            <div class="length-ticks">
              <span>1w</span><span>2w</span><span>4w</span><span>6w</span><span>8w</span><span>∞</span>
            </div>
          </div>
        </div>

        {/* Caption length */}
        <div class="length-control">
          <div class="length-header">
            <span class="length-label">Caption</span>
            <span class="length-value">{getLengthSpec(capLen).label}</span>
          </div>
          <div class="length-slider-row">
            <input
              type="range"
              class="length-slider"
              min="0"
              max="4"
              step="1"
              value={[0.5, 1, 2, 3, 0].indexOf(capLen)}
              onInput={(e) => {
                const steps: CaptionLength[] = [0.5, 1, 2, 3, 0]
                captionLength.value = steps[parseInt((e.target as HTMLInputElement).value)]
              }}
            />
            <div class="length-ticks">
              <span>½</span><span>1¶</span><span>2¶</span><span>3¶</span><span>∞</span>
            </div>
          </div>

          {/* Budget readout */}
          <div class="length-budget">
            {capLen === 0 ? (
              <span>Platform max: {platformMax.toLocaleString()} chars</span>
            ) : (
              <span>
                ~{budget.toLocaleString()} of {platformMax.toLocaleString()} chars
                {isTemplateMode && templateStatic > 0 && (
                  <span style={{ color: 'var(--text3)' }}> ({templateStatic} static)</span>
                )}
              </span>
            )}
          </div>
        </div>
      </div>
      )}

      {/* ── Outputs ── */}
      <div class="section">
        <div class="section-label">Outputs</div>
        <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginBottom: '8px' }}>
          Pick at least one — all generated in the same request, no extra wait.
        </div>

        <label class="template-list-item" style={{ cursor: 'pointer', marginBottom: '4px' }}>
          <input
            type="checkbox"
            checked={enableCaption.value}
            onChange={(e) => (enableCaption.value = (e.target as HTMLInputElement).checked)}
            style={{ accentColor: 'var(--accent)', marginRight: '6px' }}
          />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text)' }}>Instagram caption</div>
            <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginTop: '3px' }}>
              {keptNote(isEditing && !wantCaption && hasResult, activeTemplate ? `Template: ${activeTemplate.name}` : 'Title · caption · hashtags')}
            </div>
          </div>
        </label>

        <label class="template-list-item" style={{ cursor: 'pointer', marginBottom: '4px' }}>
          <input
            type="checkbox"
            checked={enableAltText.value}
            onChange={(e) => (enableAltText.value = (e.target as HTMLInputElement).checked)}
            style={{ accentColor: 'var(--accent)', marginRight: '6px' }}
          />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text)' }}>Alt text</div>
            <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginTop: '3px' }}>
              {keptNote(isEditing && !wantAltText && hasAlt, `One per image${images.length > 1 ? ` (${images.length} slides)` : ''} · accessibility + search`)}
            </div>
          </div>
        </label>

        {currentPlatform.value !== 'threads' && (
          <label class="template-list-item" style={{ cursor: 'pointer', marginBottom: 0 }}>
            <input
              type="checkbox"
              checked={enableThreadsPost.value}
              onChange={(e) => (enableThreadsPost.value = (e.target as HTMLInputElement).checked)}
              style={{ accentColor: 'var(--accent)', marginRight: '6px' }}
            />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text)' }}>Threads post</div>
              <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginTop: '3px' }}>
                {keptNote(isEditing && !enableThreadsPost.value && hasThreads, `Written natively · 300–${PLATFORMS.threads.captionMaxLength} chars, no hashtags`)}
              </div>
            </div>
          </label>
        )}

        {!hasAnyOutput && (
          <div style={{ fontSize: '11px', color: 'var(--red, #e5534b)', fontFamily: "'DM Mono', monospace", marginTop: '8px' }}>
            Nothing selected — tick an output to generate.
          </div>
        )}
      </div>

      {/* Voice selector (multi-select) — a voice only shapes the caption */}
      {wantCaption && voices.length > 0 && (
        <div class="section">
          <div class="section-label">Caption Voice</div>
          <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginBottom: '8px' }}>
            Select one or more. Multiple = generate a variant per voice.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {voices.map((v: CaptionVoice) => {
              const isSelected = selVoiceIds.includes(v.id)
              return (
                <label
                  key={v.id}
                  class={`template-list-item`}
                  style={{
                    cursor: 'pointer', marginBottom: 0,
                    borderColor: isSelected ? 'var(--accent)' : undefined,
                    background: isSelected ? 'var(--accent-dim)' : undefined,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => {
                      if (isSelected) {
                        selectedVoiceIds.value = selVoiceIds.filter((id: string) => id !== v.id)
                      } else {
                        selectedVoiceIds.value = [...selVoiceIds, v.id]
                      }
                    }}
                    style={{ accentColor: 'var(--accent)', marginRight: '6px' }}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text)' }}>{v.name}</div>
                    <div style={{ fontSize: '10px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginTop: '1px', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                      {v.description}
                    </div>
                  </div>
                </label>
              )
            })}
          </div>
        </div>
      )}

      {/* Snippet selectors when template has [User ...] fields */}
      {isTemplateMode && userFields.length > 0 && (
        <div class="section">
          <div class="section-label">Snippet Selections</div>
          {userFields.map((fieldName) => {
            const set = snippetSets.find((s: SnippetSet) => s.name === fieldName)
            const sendToLLM = !!snippetLLMContext.value[fieldName]
            return (
              <div key={fieldName} class="field-row">
                <div class="field-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>{fieldName}</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", fontWeight: 400, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={sendToLLM}
                      onChange={() => {
                        snippetLLMContext.value = {
                          ...snippetLLMContext.value,
                          [fieldName]: !sendToLLM,
                        }
                      }}
                      style={{ accentColor: 'var(--accent)' }}
                    />
                    Send to AI
                  </label>
                </div>
                {set ? (
                  <select
                    value={snippetSelections.value[fieldName] || ''}
                    onChange={(e) => {
                      snippetSelections.value = {
                        ...snippetSelections.value,
                        [fieldName]: (e.target as HTMLSelectElement).value,
                      }
                    }}
                  >
                    <option value="">Select...</option>
                    {set.options.map((opt: string) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                ) : (
                  <div style={{ fontSize: '11px', color: 'var(--red)', fontFamily: "'DM Mono', monospace" }}>
                    No snippet set "{fieldName}" found. Create it in Templates tab.
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      <div class="section">
        <button
          class="btn btn-accent btn-full"
          onClick={handleGenerate}
          disabled={generating || images.length === 0 || !hasAnyOutput}
        >
          {generating ? (
            <>
              <span class="spinner" />
              Generating...
            </>
          ) : (
            <>
              <span class="material-symbols-outlined" style={{ fontSize: '16px' }}>auto_awesome</span>
              Generate Draft
            </>
          )}
        </button>

        {error && (
          <div style={{ marginTop: '10px', fontSize: '12px', color: 'var(--red)', fontFamily: "'DM Mono', monospace" }}>
            {error}
          </div>
        )}

        {stats && !generating && <GenerationStatsLine stats={stats} />}
      </div>

      {/* Voice variant picker */}
      {Object.keys(variants).length > 1 && (
        <div class="section">
          <div class="section-label">Voice Variants</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {Object.entries(variants).map(([voiceId, variant]) => {
              const text = (variant as VoiceVariant).text
              const voice = voices.find((v: CaptionVoice) => v.id === voiceId)
              const isChosen = pickedVoice === voiceId
              return (
                <div
                  key={voiceId}
                  class="template-list-item"
                  style={{
                    cursor: 'pointer',
                    borderColor: isChosen ? 'var(--accent)' : undefined,
                    background: isChosen ? 'var(--accent-dim)' : undefined,
                  }}
                  onClick={() => {
                    chosenVoiceId.value = voiceId
                    if (isTemplateMode) {
                      assembledPost.value = text
                    } else {
                      // Each voice wrote its own title and hashtags — take them with the caption
                      const v = variant as VoiceVariant
                      editCaption.value = text
                      if (v.title !== undefined) editTitle.value = v.title
                      if (v.hashtags) editHashtags.value = v.hashtags
                    }
                    // Keep the Threads post in step with the chosen voice. Alt text is
                    // shared by every voice, so it is left as it stands — re-applying
                    // the generated copy here would undo edits and any reordering.
                    applyVariantExtras({ threadsPost: (variant as VoiceVariant).threadsPost })
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: isChosen ? 'var(--accent)' : 'var(--text)' }}>
                      {voice?.name || 'Voice'}
                      {isChosen && <span style={{ marginLeft: '6px', fontSize: '11px', color: 'var(--green)' }}>selected</span>}
                    </div>
                    <div style={{
                      fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginTop: '3px',
                      display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                      whiteSpace: 'pre-wrap',
                    }}>
                      {text}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Output tab strip — only when there's more than one output to switch between */}
      {showOutputTabs && (
        <div class="section" style={{ paddingBottom: 0 }}>
          <div class="output-tabs">
            {outputTabs.map((t) => (
              <button
                key={t.id}
                class={`output-tab ${activeOutput === t.id ? 'active' : ''}`}
                onClick={() => setOutputTab(t.id)}
              >
                {t.label}
                {t.badge && (
                  <span class={`output-tab-badge ${t.warn ? 'warn' : ''}`}>{t.badge}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Template mode: single assembled post textarea */}
      {activeOutput === 'post' && isTemplateMode && assembledPost.value && (
        <div class="section">
          <div class="section-label">Assembled Post</div>
          <div class="result-field">
            <textarea
              class="template-editor"
              rows={14}
              value={assembledPost.value}
              onInput={(e) => (assembledPost.value = (e.target as HTMLTextAreaElement).value)}
            />
            <div style={{ marginTop: '4px', fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", textAlign: 'right' }}>
              {assembledPost.value.length} characters
            </div>
          </div>
        </div>
      )}

      {/* Classic mode: title/caption/hashtags */}
      {activeOutput === 'post' && !isTemplateMode && editCaption.value && (
        <>
          <div class="section">
            <div class="section-label">Title</div>
            <div class="result-field">
              <input
                type="text"
                value={editTitle.value}
                onInput={(e) => (editTitle.value = (e.target as HTMLInputElement).value)}
                placeholder="Post title..."
              />
            </div>
          </div>

          <div class="section">
            <div class="section-label">Caption</div>
            <div class="result-field">
              <textarea
                rows={8}
                value={editCaption.value}
                onInput={(e) => (editCaption.value = (e.target as HTMLTextAreaElement).value)}
              />
              <div style={{ marginTop: '4px', fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", textAlign: 'right' }}>
                {editCaption.value.length} / 2200
              </div>
            </div>
          </div>

          <div class="section">
            <div class="section-label">Hashtags</div>
            <div class="hashtag-chips">
              {editHashtags.value.map((tag: string) => (
                <span key={tag} class="hashtag-chip">
                  #{tag}
                  <button onClick={() => removeHashtag(tag)}>&times;</button>
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
              <input
                type="text"
                placeholder="Add hashtag..."
                value={newHashtag}
                onInput={(e) => setNewHashtag((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addHashtag() } }}
                style={{ flex: 1 }}
              />
              <button class="btn btn-ghost btn-sm" onClick={addHashtag}>Add</button>
            </div>
          </div>
        </>
      )}

      {/* ── Alt text (one per image) ── */}
      {activeOutput === 'alt' && hasAlt && (
        <div class="section">
          <div class="section-label">Alt Text</div>
          <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginBottom: '8px' }}>
            Paste into Instagram under Advanced settings → Write alt text.
          </div>
          {/* One row per image, in carousel order — the same list, read the same way,
              as the Deliver tab, so the two can never show different pairings. An image
              added after the run gets an empty box rather than no box. */}
          {(images as DraftImage[]).map((img, i) => { const alt: string = editAltText.value[i] ?? ''; return (
            <div key={img.id} class="result-field alt-text-row" style={{ marginBottom: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                {altThumbs[img.id] && (
                  <img
                    src={altThumbs[img.id]}
                    alt={img.filename}
                    style={{ width: '40px', height: '40px', objectFit: 'cover', borderRadius: '4px', flexShrink: 0 }}
                  />
                )}
                <div class="alt-text-row-label" style={{ fontSize: '11px', color: 'var(--text2)', fontFamily: "'DM Mono', monospace", overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                  {images.length > 1 ? `Slide ${i + 1} of ${images.length} · ` : ''}{img.filename}
                </div>
                <button
                  class="btn btn-ghost btn-sm"
                  style={{ flexShrink: 0 }}
                  onClick={() => regenerateAlt(img)}
                  disabled={generating || !!regenAltId}
                  title="Write this image's alt text again"
                >
                  {regenAltId === img.id ? <span class="spinner" /> : 'Regenerate'}
                </button>
              </div>
              {staleAltImageIds.value.includes(img.id) && (
                <div class="alt-text-stale" style={{ fontSize: '11px', color: 'var(--amber, #d29922)', fontFamily: "'DM Mono', monospace", marginBottom: '4px' }}>
                  Image cropped since this was written — regenerate or check it by hand
                </div>
              )}
              <textarea
                rows={4}
                value={alt}
                placeholder="Alt text for this image..."
                onInput={(e) => {
                  const next = Array.from({ length: images.length }, (_, k) => editAltText.value[k] ?? '')
                  next[i] = (e.target as HTMLTextAreaElement).value
                  editAltText.value = next
                  // Editing it by hand counts as having checked it
                  if (staleAltImageIds.value.includes(img.id)) {
                    staleAltImageIds.value = staleAltImageIds.value.filter((id: string) => id !== img.id)
                  }
                }}
              />
              <div style={{
                marginTop: '4px', fontSize: '11px', fontFamily: "'DM Mono', monospace", textAlign: 'right',
                color: alt.length > ALT_TEXT_MAX ? 'var(--red, #e5534b)' : 'var(--text3)',
              }}>
                {alt.length} / {ALT_TEXT_MAX} chars
                {alt.length > ALT_TEXT_MAX
                  ? ` · over Instagram's limit, trim it`
                  : ` · first ~${ALT_TEXT_DESCRIPTION_TARGET} carry the description`}
              </div>
            </div>
          )})}
        </div>
      )}

      {/* ── Threads post (includes the credits block, all editable) ── */}
      {activeOutput === 'threads' && hasThreads && (
        <div class="section">
          <div class="section-label">Threads Post</div>
          <div style={{ fontSize: '11px', color: 'var(--text3)', fontFamily: "'DM Mono', monospace", marginBottom: '8px' }}>
            Credits included below — fill in the In Frame and Agency handles here.
          </div>
          <div class="result-field">
            <textarea
              rows={14}
              value={editThreadsPost.value}
              onInput={(e) => (editThreadsPost.value = (e.target as HTMLTextAreaElement).value)}
            />
            {(() => {
              const total = editThreadsPost.value.length
              const over = total - PLATFORMS.threads.captionMaxLength
              return (
                <div style={{
                  marginTop: '4px', fontSize: '11px', fontFamily: "'DM Mono', monospace",
                  textAlign: 'right', color: over > 0 ? 'var(--red, #e5534b)' : 'var(--text3)',
                }}>
                  {total} / {PLATFORMS.threads.captionMaxLength}
                  {over > 0 ? ` · over by ${over}` : ` · ${-over} to spare`}
                </div>
              )
            })()}
          </div>
        </div>
      )}
    </>
  )
}
