import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, ImageBroken, ImageSquare, SpinnerGap, X } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MarkdownText } from '@/components/MarkdownText'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { getServerUrl } from '@/lib/config'
import { shrinkImage } from '@/lib/shrinkImage'

export type Recipe = Record<'temperature' | 'final_weight' | 'variables' | 'stages', unknown>

interface Change {
  field: string
  stage?: string
  label?: string
  from: string | null
  to: string | null
}

interface Proposal {
  base: Recipe
  revised: Recipe
  changes: Change[]
  /** The recipe as the machine stored it, once applied: what Undo expects to find there. */
  saved?: Recipe
  status?: 'applied' | 'undone'
}

/** Facts about the coffee that the AI offers to save in the description. */
interface Facts {
  items: { label: string; from: string | null; to: string }[]
  status?: 'saved'
}

interface Message {
  role: 'user' | 'assistant'
  text: string
  /** Data URLs; '' for a picture dropped because the browser's storage was full. */
  images?: string[]
  proposal?: Proposal
  facts?: Facts
  /** The AI proposed a recipe that failed the checks. */
  invalid?: boolean
}

const MAX_IMAGES = 4 // per message
const SENT_IMAGES = 8 // the server uses this many, the newest

const storageKey = (profileName: string) => `recipe-chat:${profileName}`

function load(profileName: string): Message[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey(profileName)) ?? '[]')
    return Array.isArray(stored) ? stored : []
  } catch {
    return []
  }
}

function store(profileName: string, messages: Message[]) {
  // Pictures can fill the storage: then the oldest ones are left out of what is stored.
  const pictures = messages.flatMap((m) => m.images ?? []).filter(Boolean).length
  for (let kept = pictures; kept >= 0; kept--) {
    try {
      if (messages.length) localStorage.setItem(storageKey(profileName), JSON.stringify(newestImages(messages, kept)))
      else localStorage.removeItem(storageKey(profileName))
      return
    } catch {
      // Try with one picture fewer. Without any, the chat still works until the page is closed.
    }
  }
}

/** The messages with only the newest `count` pictures; '' takes the place of the others. */
function newestImages(messages: Message[], count: number): Message[] {
  let drop = messages.flatMap((m) => m.images ?? []).filter(Boolean).length - count
  return messages.map((m) => (m.images ? { ...m, images: m.images.map((url) => (url && drop-- > 0 ? '' : url)) } : m))
}

class HttpError extends Error {
  constructor(readonly status: number, detail?: string) {
    super(detail || `HTTP ${status}`)
  }
}

/** A conversation with the AI about one recipe. Proposed changes are saved only on a tap. */
export function RecipeChat({ profileName, open, onOpenChange, onRecipeChanged, onDescriptionChanged }: {
  profileName: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onRecipeChanged: (recipe: Recipe) => void
  onDescriptionChanged: (description: string) => void
}) {
  const { t } = useTranslation()
  const [messages, setMessages] = useState<Message[]>(() => load(profileName))
  const [draft, setDraft] = useState('')
  const [images, setImages] = useState<string[]>([])
  const [reading, setReading] = useState(false)
  const [pending, setPending] = useState<Message | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [open, messages.length, pending, error])

  const update = (next: Message[]) => {
    store(profileName, next)
    setMessages(next)
  }

  const post = async (path: string, body: unknown) => {
    const url = `${await getServerUrl()}/api/profile/${encodeURIComponent(profileName)}/${path}`
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new HttpError(response.status, data.detail)
    return data
  }

  const addImages = async (files: File[]) => {
    const pictures = files.filter((f) => f.type.startsWith('image/'))
    const room = MAX_IMAGES - images.length
    if (pictures.length > room) toast.error(t('recipeChat.tooManyImages', { count: MAX_IMAGES }))
    setReading(true)
    const read = await Promise.allSettled(pictures.slice(0, room).map(shrinkImage))
    setReading(false)
    if (pictures.length < files.length || read.some((r) => r.status === 'rejected')) toast.error(t('recipeChat.imageFailed'))
    setImages((old) => [...old, ...read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))].slice(0, MAX_IMAGES))
  }

  const canSend = (!!draft.trim() || images.length > 0) && !reading && pending === null && !saving

  const send = async (suggested?: string) => {
    if (suggested ? pending !== null || saving : !canSend) return
    const text = suggested ?? draft.trim()
    const attached = suggested ? [] : images
    const message: Message = { role: 'user', text, ...(attached.length && { images: attached }) }
    const asked: Message[] = [...messages, message]
    if (!suggested) {
      setDraft('')
      setImages([])
    }
    setError(null)
    setPending(message)
    try {
      const data = await post('chat', {
        messages: newestImages(asked, SENT_IMAGES).map((m) => ({
          role: m.role,
          text: m.text,
          ...(m.images && { images: m.images }),
          ...(m.proposal && { proposal: { changes: m.proposal.changes, status: m.proposal.status } }),
          ...(m.facts && { facts: m.facts }),
        })),
      })
      update([...asked, {
        role: 'assistant',
        text: data.reply,
        ...(data.proposal && { proposal: data.proposal }),
        ...(data.facts && { facts: { items: data.facts } }),
        ...(data.invalid && { invalid: true }),
      }])
    } catch (err) {
      console.error('Recipe chat failed:', err)
      // Give the message back, in front of anything typed since.
      setDraft((typed) => [text, typed].filter(Boolean).join('\n'))
      setImages((added) => [...attached, ...added].slice(0, MAX_IMAGES))
      setError(err instanceof HttpError ? err.message : t('recipeChat.failed'))
    } finally {
      setPending(null)
    }
  }

  const save = async (index: number, undo: boolean) => {
    const proposal = messages[index].proposal!
    setSaving(true)
    try {
      const { recipe } = await post('chat/apply', undo
        ? { base: proposal.saved, revised: proposal.base, undo: true }
        : { base: proposal.base, revised: proposal.revised })
      const changed: Proposal = undo
        ? { ...proposal, base: recipe, saved: undefined, status: 'undone' }
        : { ...proposal, saved: recipe, status: 'applied' }
      update(messages.map((m, i) => (i === index ? { ...m, proposal: changed } : m)))
      onRecipeChanged(recipe)
    } catch (err) {
      console.error('Saving the recipe failed:', err)
      toast.error(t(err instanceof HttpError && err.status === 409 ? 'recipeChat.conflict' : 'recipeChat.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const saveFacts = async (index: number) => {
    const facts = messages[index].facts!
    setSaving(true)
    try {
      const { description } = await post('chat/facts', { facts: facts.items })
      update(messages.map((m, i) => (i === index ? { ...m, facts: { ...facts, status: 'saved' } } : m)))
      onDescriptionChanged(description)
    } catch (err) {
      console.error('Saving the facts failed:', err)
      toast.error(t('recipeChat.factsFailed'))
    } finally {
      setSaving(false)
    }
  }

  const startOver = () => {
    if (!window.confirm(t('recipeChat.newChatConfirm'))) return
    update([])
    setError(null)
  }

  const lastProposal = messages.map((m) => !!m.proposal).lastIndexOf(true)
  const lastApplied = messages.map((m) => m.proposal?.status).lastIndexOf('applied')
  const shown: Message[] = pending === null ? messages : [...messages, pending]

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="h-dvh w-full gap-0 sm:max-w-lg [&>button:last-child]:top-[max(1rem,env(safe-area-inset-top))]"
        // The app goes back a page on a swipe anywhere in the document.
        onTouchEnd={(e) => e.stopPropagation()}
      >
        <SheetHeader className="border-b pr-12 pt-[max(1rem,env(safe-area-inset-top))]">
          <SheetTitle>{t('recipeChat.title')}</SheetTitle>
          <SheetDescription className="truncate">{profileName}</SheetDescription>
          {messages.length > 0 && (
            <Button variant="outline" size="sm" className="self-start" onClick={startOver} disabled={pending !== null || saving}>
              {t('recipeChat.newChat')}
            </Button>
          )}
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4" role="log" aria-live="polite">
          {shown.length === 0 && (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">{t('recipeChat.intro')}</p>
              <Button variant="outline" size="sm" className="h-auto whitespace-normal py-2 text-left" onClick={() => void send(t('recipeChat.findProfiles'))}>
                {t('recipeChat.findProfiles')}
              </Button>
            </div>
          )}
          {shown.map((message, i) => (
            <div key={i} className={message.role === 'user' ? 'ml-8 flex justify-end' : 'space-y-3'}>
              {message.role === 'user' ? (
                <div className="flex min-w-0 flex-col items-end gap-2">
                  {!!message.images?.length && (
                    <div className="flex flex-wrap justify-end gap-2">
                      {message.images.map((url, j) => url ? (
                        <img key={j} src={url} alt={t('recipeChat.image', { number: j + 1 })} className="max-h-48 max-w-full rounded-[12px]" />
                      ) : (
                        <span key={j} role="img" aria-label={t('recipeChat.imageGone')} title={t('recipeChat.imageGone')} className="flex size-16 items-center justify-center rounded-[12px] border text-muted-foreground">
                          <ImageBroken size={24} />
                        </span>
                      ))}
                    </div>
                  )}
                  {message.text && (
                    <p className="max-w-full rounded-2xl bg-primary/15 px-4 py-2.5 text-sm whitespace-pre-wrap break-words">{message.text}</p>
                  )}
                </div>
              ) : (
                <>
                  <MarkdownText className="text-sm break-words">{message.text}</MarkdownText>
                  {message.invalid && <p className="text-sm text-destructive">{t('recipeChat.invalid')}</p>}
                  {message.facts && (
                    <div className="space-y-3 rounded-xl border bg-secondary/50 p-4">
                      <dl className="space-y-2.5 text-sm">
                        {message.facts.items.map((fact) => (
                          <div key={fact.label}>
                            <dt className="text-muted-foreground">{fact.label}</dt>
                            <dd className="break-words">
                              {fact.from && <span className="text-muted-foreground">{fact.from}{' → '}</span>}
                              <span className="font-semibold">{fact.to}</span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                      {message.facts.status === 'saved' ? (
                        <p className="text-sm font-medium">{t('recipeChat.factsSaved')}</p>
                      ) : (
                        <Button variant="outline" className="w-full" disabled={saving || pending !== null} onClick={() => void saveFacts(i)}>
                          {t('recipeChat.saveFacts')}
                        </Button>
                      )}
                    </div>
                  )}
                  {message.proposal && (
                    <div className="space-y-3 rounded-xl border bg-secondary/50 p-4">
                      <dl className="space-y-2.5 text-sm">
                        {message.proposal.changes.map((change, j) => (
                          <div key={j}>
                            <dt className="text-muted-foreground">
                              {[
                                change.stage,
                                change.field === 'variable' || change.field === 'other'
                                  ? change.label
                                  : t(`recipeChat.field.${change.field}`),
                                change.field === 'stage' && change.label,
                              ].filter(Boolean).join(': ')}
                            </dt>
                            <dd className="break-words">
                              <span className="text-muted-foreground">{change.from ?? t('recipeChat.none')}</span>
                              {' → '}
                              <span className="font-semibold">{change.to ?? t('recipeChat.removed')}</span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                      {message.proposal.status && (
                        <p className="text-sm font-medium">{t(`recipeChat.${message.proposal.status}`)}</p>
                      )}
                      {i === lastApplied ? (
                        <Button variant="outline" size="sm" disabled={saving || pending !== null} onClick={() => void save(i, true)}>
                          {t('recipeChat.undo')}
                        </Button>
                      ) : i === lastProposal && (
                        <Button className="w-full" disabled={saving || pending !== null} onClick={() => void save(i, false)}>
                          {saving && <SpinnerGap size={16} className="mr-2 animate-spin" />}
                          {t('recipeChat.apply')}
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
          {pending !== null && (
            <p className="flex items-center text-sm text-muted-foreground">
              <SpinnerGap size={16} className="mr-2 animate-spin" />
              {t('recipeChat.thinking')}
            </p>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div ref={endRef} />
        </div>

        {(images.length > 0 || reading) && (
          <div className="flex items-center gap-3 border-t px-3 pt-3">
            {images.map((url, i) => (
              <div key={i} className="relative">
                <img src={url} alt={t('recipeChat.image', { number: i + 1 })} className="size-16 rounded-[10px] object-cover" />
                <button
                  type="button"
                  aria-label={t('recipeChat.removeImage', { number: i + 1 })}
                  className="absolute -top-2 -right-2 flex size-7 items-center justify-center rounded-full border bg-background"
                  onClick={() => setImages((old) => old.filter((_, j) => j !== i))}
                >
                  <X size={14} weight="bold" />
                </button>
              </div>
            ))}
            {reading && <SpinnerGap size={20} className="animate-spin text-muted-foreground" />}
          </div>
        )}
        <form
          className={`flex items-end gap-2 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${images.length || reading ? '' : 'border-t'}`}
          onSubmit={(e) => { e.preventDefault(); void send() }}
        >
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            data-testid="recipe-chat-images"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])]
              e.target.value = '' // so that the same picture can be chosen again
              void addImages(files)
            }}
          />
          <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={t('recipeChat.addImages')} title={t('recipeChat.addImages')} disabled={reading || images.length >= MAX_IMAGES} onClick={() => fileRef.current?.click()}>
            <ImageSquare size={22} />
          </Button>
          <Textarea
            onPaste={(e) => {
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
              if (!files.length || reading) return
              e.preventDefault()
              void addImages(files)
            }}
            aria-label={t('recipeChat.placeholder')}
            placeholder={t('recipeChat.placeholder')}
            // 16px: iOS zooms in on smaller fields
            className="max-h-40 min-h-11 flex-1 resize-none py-2.5 text-base"
            rows={1}
            maxLength={4000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
          />
          <Button type="submit" size="icon" className="size-11 shrink-0" aria-label={t('recipeChat.send')} disabled={!canSend}>
            <ArrowUp size={18} weight="bold" />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  )
}
