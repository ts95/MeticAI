import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, SpinnerGap } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MarkdownText } from '@/components/MarkdownText'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { getServerUrl } from '@/lib/config'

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

interface Message {
  role: 'user' | 'assistant'
  text: string
  proposal?: Proposal
  /** The AI proposed a recipe that failed the checks. */
  invalid?: boolean
}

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
  try {
    if (messages.length) localStorage.setItem(storageKey(profileName), JSON.stringify(messages))
    else localStorage.removeItem(storageKey(profileName))
  } catch {
    // Storage full or unavailable: the chat still works until the page is closed.
  }
}

class HttpError extends Error {
  constructor(readonly status: number, detail?: string) {
    super(detail || `HTTP ${status}`)
  }
}

/** A conversation with the AI about one recipe. Proposed changes are saved only on a tap. */
export function RecipeChat({ profileName, open, onOpenChange, onRecipeChanged }: {
  profileName: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onRecipeChanged: (recipe: Recipe) => void
}) {
  const { t } = useTranslation()
  const [messages, setMessages] = useState<Message[]>(() => load(profileName))
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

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

  const send = async (suggested?: string) => {
    const text = suggested ?? draft.trim()
    if (!text || pending !== null || saving) return
    const asked: Message[] = [...messages, { role: 'user', text }]
    if (!suggested) setDraft('')
    setError(null)
    setPending(text)
    try {
      const data = await post('chat', {
        messages: asked.map((m) => ({
          role: m.role,
          text: m.text,
          ...(m.proposal && { proposal: { changes: m.proposal.changes, status: m.proposal.status } }),
        })),
      })
      update([...asked, {
        role: 'assistant',
        text: data.reply,
        ...(data.proposal && { proposal: data.proposal }),
        ...(data.invalid && { invalid: true }),
      }])
    } catch (err) {
      console.error('Recipe chat failed:', err)
      // Give the message back, in front of anything typed since.
      setDraft((typed) => [text, typed].filter(Boolean).join('\n'))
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

  const startOver = () => {
    if (!window.confirm(t('recipeChat.newChatConfirm'))) return
    update([])
    setError(null)
  }

  const lastProposal = messages.map((m) => !!m.proposal).lastIndexOf(true)
  const lastApplied = messages.map((m) => m.proposal?.status).lastIndexOf('applied')
  const shown: Message[] = pending === null ? messages : [...messages, { role: 'user', text: pending }]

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
                <p className="rounded-2xl bg-primary/15 px-4 py-2.5 text-sm whitespace-pre-wrap break-words">{message.text}</p>
              ) : (
                <>
                  <MarkdownText className="text-sm break-words">{message.text}</MarkdownText>
                  {message.invalid && <p className="text-sm text-destructive">{t('recipeChat.invalid')}</p>}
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

        <form
          className="flex items-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          onSubmit={(e) => { e.preventDefault(); void send() }}
        >
          <Textarea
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
          <Button type="submit" size="icon" className="size-11 shrink-0" aria-label={t('recipeChat.send')} disabled={!draft.trim() || pending !== null || saving}>
            <ArrowUp size={18} weight="bold" />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  )
}
