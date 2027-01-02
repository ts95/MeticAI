import { readFileSync } from 'node:fs'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RecipeChat } from './RecipeChat'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/lib/config', () => ({ getServerUrl: async () => '' }))
vi.mock('@/lib/shrinkImage', () => ({
  shrinkImage: async (f: File) => {
    if (f.name === 'bad.png') throw new Error('unreadable')
    return `data:image/jpeg;base64,${f.name}`
  },
}))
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
  const onDescriptionChanged = vi.fn()
  const view = render(
    <RecipeChat profileName="Test Roast" open onOpenChange={() => {}} onRecipeChanged={onRecipeChanged} onDescriptionChanged={onDescriptionChanged} />,
  )
  return { ...view, onRecipeChanged, onDescriptionChanged }
}

const field = () => screen.getByLabelText('recipeChat.placeholder') as HTMLTextAreaElement
function say(text: string) {
  fireEvent.change(field(), { target: { value: text } })
  fireEvent.click(screen.getByLabelText('recipeChat.send'))
}

const attach = (...names: string[]) =>
  fireEvent.change(screen.getByTestId('recipe-chat-images'), {
    target: { files: names.map((n) => new File(['x'], n, { type: 'image/png' })) },
  })
const pictures = () => screen.queryAllByAltText('recipeChat.image').map((i) => i.getAttribute('src'))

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

  it('saves offered facts only on a tap, and says so in the next question', async () => {
    const { onDescriptionChanged } = open()
    const items = [{ label: 'Process', from: 'Honey', to: 'Washed' }]
    answer({ reply: 'It is washed.', facts: items })
    say('See the bag')
    await screen.findByText('Washed')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    answer({ detail: 'x' }, 502)
    fireEvent.click(screen.getByText('recipeChat.saveFacts'))
    await waitFor(() => expect(screen.getByText('recipeChat.saveFacts')).toBeEnabled())
    expect(onDescriptionChanged).not.toHaveBeenCalled()

    answer({ description: 'New' })
    fireEvent.click(screen.getByText('recipeChat.saveFacts'))
    await screen.findByText('recipeChat.factsSaved')
    expect(fetchMock.mock.calls[2][0]).toBe('/api/profile/Test%20Roast/chat/facts')
    expect(sent(2)).toEqual({ facts: items })
    expect(onDescriptionChanged).toHaveBeenCalledWith('New')

    answer({ reply: 'Good.' })
    say('And now?')
    await screen.findByText('Good.')
    expect(sent(3).messages[1].facts).toEqual({ items, status: 'saved' })
  })

  it('sends pictures, without text too, and again with the next question', async () => {
    open()
    attach('a', 'bad.png', 'b')
    await waitFor(() => expect(pictures()).toHaveLength(2))
    fireEvent.click(screen.getAllByLabelText('recipeChat.removeImage')[0])
    answer({ reply: 'A washed coffee.' })
    fireEvent.click(screen.getByLabelText('recipeChat.send'))
    await screen.findByText('A washed coffee.')
    const first = { role: 'user', text: '', images: ['data:image/jpeg;base64,b'] }
    expect(sent(0).messages).toEqual([first])
    expect(pictures()).toEqual(first.images)
    answer({ reply: 'Yes.' })
    say('Sure?')
    await screen.findByText('Yes.')
    expect(sent(1).messages[0]).toEqual(first)
    expect(sent(1).messages[2]).toEqual({ role: 'user', text: 'Sure?' })
  })

  it('takes at most four pictures, and gives them back when sending fails', async () => {
    open()
    attach('1', '2', '3', '4', '5')
    await waitFor(() => expect(pictures()).toHaveLength(4))
    expect(screen.getByLabelText('recipeChat.addImages')).toBeDisabled()
    answer({ detail: 'Usage limit reached' }, 502)
    fireEvent.click(screen.getByLabelText('recipeChat.send'))
    await screen.findByText('Usage limit reached')
    expect(pictures()).toHaveLength(4)
    expect(screen.getAllByLabelText('recipeChat.removeImage')).toHaveLength(4)
  })

  it('drops the oldest pictures from storage when it is full, not the conversation', async () => {
    const real = localStorage.setItem.bind(localStorage)
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (v.includes('base64,old')) throw new DOMException('full', 'QuotaExceededError')
      real(k, v)
    })
    const view = open()
    attach('old', 'new')
    await waitFor(() => expect(pictures()).toHaveLength(2))
    answer({ reply: 'Seen.' })
    fireEvent.click(screen.getByLabelText('recipeChat.send'))
    await screen.findByText('Seen.')
    expect(pictures()).toHaveLength(2)
    view.unmount()
    full.mockRestore()

    open()
    expect(screen.getByText('Seen.')).toBeInTheDocument()
    expect(pictures()).toEqual(['data:image/jpeg;base64,new'])
    expect(screen.getByLabelText('recipeChat.imageGone')).toBeInTheDocument()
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
