import { readFileSync } from 'node:fs'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RecipeChat } from './RecipeChat'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/lib/config', () => ({ getServerUrl: async () => '' }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const recipe = (temperature: number) => ({ temperature, final_weight: 40, variables: [], stages: [] })
const PROPOSAL = {
  base: recipe(93),
  revised: recipe(91),
  changes: [{ field: 'temperature', from: '93 °C', to: '91 °C' }],
}

const fetchMock = vi.fn()
const answer = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }))
const sent = (call: number) => JSON.parse(fetchMock.mock.calls[call][1].body)

function open() {
  const onRecipeChanged = vi.fn()
  const view = render(
    <RecipeChat profileName="Test Roast" open onOpenChange={() => {}} onRecipeChanged={onRecipeChanged} />,
  )
  return { ...view, onRecipeChanged }
}

const field = () => screen.getByLabelText('recipeChat.placeholder') as HTMLTextAreaElement
function say(text: string) {
  fireEvent.change(field(), { target: { value: text } })
  fireEvent.click(screen.getByLabelText('recipeChat.send'))
}

beforeEach(() => {
  localStorage.clear()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

describe('RecipeChat', () => {
  it('offers a search for community profiles in an empty chat, and keeps what was typed', async () => {
    open()
    answer({ reply: 'See [a profile](https://example.test/p).' })
    fireEvent.change(field(), { target: { value: 'half a thought' } })
    fireEvent.click(screen.getByText('recipeChat.findProfiles'))
    const link = await screen.findByText('a profile')
    expect(link).toHaveAttribute('href', 'https://example.test/p')
    expect(sent(0).messages).toEqual([{ role: 'user', text: 'recipeChat.findProfiles' }])
    expect(field().value).toBe('half a thought')
    expect(screen.queryByText('recipeChat.findProfiles', { selector: 'button' })).toBeNull()
  })

  it('applies a proposal only on a tap, then undoes it', async () => {
    const { onRecipeChanged } = open()
    answer({ reply: 'Try it cooler.', proposal: PROPOSAL })
    say('Too bitter')
    await screen.findByText('91 °C')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/profile/Test%20Roast/chat')

    // The machine stores it with a field of its own; Undo must expect that version.
    const stored = { ...recipe(91), stages: [{ added: true }] }
    answer({ recipe: stored })
    fireEvent.click(screen.getByText('recipeChat.apply'))
    fireEvent.click(await screen.findByText('recipeChat.undo'))
    expect(sent(1)).toEqual({ base: PROPOSAL.base, revised: PROPOSAL.revised })
    expect(onRecipeChanged).toHaveBeenCalledWith(stored)

    answer({ recipe: recipe(93) })
    fireEvent.click(screen.getByText('recipeChat.undo'))
    await screen.findByText('recipeChat.undone')
    expect(sent(2)).toEqual({ base: stored, revised: PROPOSAL.base, undo: true })
    expect(screen.getByText('recipeChat.apply')).toBeInTheDocument()
  })

  it('sends the conversation so far, with what became of the proposals', async () => {
    open()
    answer({ reply: 'Try it cooler.', proposal: PROPOSAL })
    say('Too bitter')
    await screen.findByText('91 °C')
    answer({ reply: 'Because of the roast.', proposal: null })
    say('Why?')
    await screen.findByText('Because of the roast.')
    expect(sent(1).messages).toEqual([
      { role: 'user', text: 'Too bitter' },
      { role: 'assistant', text: 'Try it cooler.', proposal: { changes: PROPOSAL.changes } },
      { role: 'user', text: 'Why?' },
    ])
    expect(screen.getByText('recipeChat.apply')).toBeInTheDocument()
  })

  it('gives a message back when it fails, and keeps it out of the conversation', async () => {
    open()
    answer({ detail: 'Usage limit reached' }, 502)
    say('Too bitter')
    await screen.findByText('Usage limit reached')
    expect(field().value).toBe('Too bitter')
    expect(localStorage.length).toBe(0)
  })

  it('remembers the conversation until a new chat is started', async () => {
    const first = open()
    answer({ reply: 'How bitter?', proposal: null })
    say('Too bitter')
    await screen.findByText('How bitter?')
    first.unmount()

    open()
    expect(screen.getByText('How bitter?')).toBeInTheDocument()
    vi.stubGlobal('confirm', () => true)
    fireEvent.click(screen.getByText('recipeChat.newChat'))
    await waitFor(() => expect(screen.queryByText('How bitter?')).toBeNull())
    expect(localStorage.length).toBe(0)
  })
})

describe('translations', () => {
  const source = readFileSync('src/components/RecipeChat.tsx', 'utf8')
  const used = [
    ...[...source.matchAll(/'recipeChat\.(\w+)'/g)].map((m) => m[1]),
    'open', 'applied', 'undone',
    // Everything the server can send as a change, except "variable" and "other", which bring a label.
    ...['temperature', 'final_weight', 'stage', 'order', 'name', 'type', 'curve', 'exit_triggers', 'limits'].map((f) => `field.${f}`),
  ]
  it.each(['en', 'sv', 'es', 'it', 'fr', 'de'])('has every text in %s', (lng) => {
    const { recipeChat } = JSON.parse(readFileSync(`public/locales/${lng}/translation.json`, 'utf8'))
    const missing = used.filter((key) => !key.split('.').reduce((o, k) => o?.[k], recipeChat))
    expect(used.length).toBeGreaterThan(20)
    expect(missing).toEqual([])
  })
})
