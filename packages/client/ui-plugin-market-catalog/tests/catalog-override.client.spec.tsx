// @vitest-environment jsdom
import type { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.tsx'
import { en } from '../src/client/locales.ts'

type Market = Pick<Context['remote']['pluginMarket'], 'listIndexes' | 'search' | 'setIndexes'>
type Page = Extract<Awaited<ReturnType<Market['search']>>, { ok: true }>['value']
type Install = PropsRuntime<'plugins.tab'>['install']

const index = 'git+https://index.example/org/plugins.git?path=market%2Findex.json&ref=main'
const pin = 'a'.repeat(40)
const fragment = '#' + pin + '&path:/apps/workflow'
const originalSpec = 'git+https://original.example/team/plugins.git' + fragment
const mirror = 'ssh://git@mirror.example/team/plugins.git'
const metadata = { categories: {}, labels: {}, sortKeys: {} }

afterEach(() => { localStorage.clear() })

function listing(git: boolean): Page['entries'][number] {
  return {
    name: git ? 'git-workflow' : 'npm-workflow',
    title: { en: git ? 'Git workflow' : 'Registry workflow' },
    defaultVersion: '1.0.0',
    metadata: { keywords: [], labels: [], sortKeys: {} },
    installation: { status: 'not-installed' },
    versions: [{
      version: '1.0.0', publishTimestamp: 0, engines: {}, update: false, compatibility: { compatible: true },
      source: git ? { type: 'git', url: 'https://original.example/team/plugins.git', path: 'apps/workflow', commit: pin }
        : { type: 'npm', registry: 'https://registry.example/' },
      install: git ? { spec: originalSpec } : { spec: 'npm-workflow@1.0.0', registry: 'https://registry.example/' },
    }],
  }
}

function page(url: string): Page {
  return { url, title: { en: 'Workflows' }, metadata, entries: [listing(true), listing(false)], fetchedAt: 0, total: 2, nextOffset: null }
}

async function mountCatalog(overrides: Partial<Market> = {}) {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const install = vi.fn<Install>()
  const market: Market = {
    listIndexes: () => Promise.resolve({ ok: true, value: [{ url: index }, { url: 'git+https://other.example/team/plugins.git' }] }),
    search: url => Promise.resolve({ ok: true, value: page(url) }),
    setIndexes: () => Promise.resolve({ ok: true, value: undefined }),
    ...overrides,
  }
  runtime.remote.provideNamespaces({ pluginMarket: market })
  await runtime.declare({ 'plugins.tab': { kind: 'list', scope: 'root' } })
  const plugin = await runtime.mount({ apply, inject })
  const { view } = runtime.renderSlot('plugins.tab', {
    install, openPackage: vi.fn(), update: vi.fn(), page: undefined, openPage: vi.fn(), closePage: vi.fn(),
  })
  const gear = await view.findByRole('button', { name: en.sourceSettings })
  fireEvent.click(gear)
  return { runtime, plugin, view, install }
}

it('applies a persisted preference to Git installs and passes registry installs through', async () => {
  const { runtime, plugin, view, install } = await mountCatalog()
  await view.findByTitle('Install Git workflow 1.0.0')
  const toggle = view.getByRole('switch', { name: en.preferIndexRepository })
  const installGit = () => {
    const button = view.getByTitle('Install Git workflow 1.0.0')
    fireEvent.click(button)
  }
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  expect(view.queryByRole('status')).toBeNull()
  installGit()
  expect(install).toHaveBeenLastCalledWith({ spec: originalSpec, title: 'Git workflow', version: '1.0.0' })

  fireEvent.click(toggle)
  expect(view.getByRole('status').textContent).toContain('https://index.example/org/plugins.git')
  installGit()
  expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ spec: 'git+https://index.example/org/plugins.git' + fragment }))

  const field = view.getByRole('textbox', { name: en.customRepository })
  fireEvent.change(field, { target: { value: mirror } })
  expect(view.getByRole('status').textContent).toContain(mirror)
  installGit()
  expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ spec: 'git+' + mirror + fragment }))
  fireEvent.click(view.getByTitle('Install Registry workflow 1.0.0'))
  expect(install).toHaveBeenLastCalledWith({
    spec: 'npm-workflow@1.0.0', registry: 'https://registry.example/', title: 'Registry workflow', version: '1.0.0',
  })

  fireEvent.change(field, { target: { value: 'ssh://git:secret@mirror.example/team/plugins.git' } })
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(view.getByRole('alert').textContent).toBe(en.invalidRepository)
  expect(view.queryByRole('status')).toBeNull()
  installGit()
  expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ spec: originalSpec }))
  await plugin.dispose()
  await runtime.mount({ apply, inject })
  fireEvent.click(await view.findByRole('button', { name: en.sourceSettings }))
  const stored = view.getByRole<HTMLInputElement>('textbox', { name: en.customRepository })
  expect(stored.value).toBe(mirror)
  expect(view.getByRole('switch', { name: en.preferIndexRepository }).getAttribute('aria-checked')).toBe('true')
})

it('keeps override usable for the current view when browser storage throws', async () => {
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Cannot read preferences') })
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Cannot save preferences') })
  try {
    const { view, install } = await mountCatalog()
    const field = view.getByRole<HTMLInputElement>('textbox', { name: en.customRepository })
    expect(field.value).toBe('')
    fireEvent.change(field, { target: { value: mirror } })
    fireEvent.click(await view.findByTitle('Install Git workflow 1.0.0'))
    expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ spec: 'git+' + mirror + fragment }))
  } finally {
    read.mockRestore()
    write.mockRestore()
  }
})

it.each(['Remote error', 'rejected call'] as const)('replaces an unreadable index source after a %s', async (failure) => {
  const replacement = 'https://new.example/market/index.json'
  const message = 'The index branch no longer exists'
  let urls = [index]
  const search = vi.fn<Market['search']>((url) => {
    if (url === replacement) return Promise.resolve({ ok: true, value: page(url) })
    return failure === 'Remote error'
      ? Promise.resolve({ ok: false, error: new RemoteError('plugin-market/fetch-failed', message, { url, reason: message }) })
      : Promise.reject(new Error(message))
  })
  const setIndexes = vi.fn<Market['setIndexes']>((next) => {
    urls = next
    return Promise.resolve({ ok: true, value: undefined })
  })
  const { view } = await mountCatalog({
    listIndexes: () => Promise.resolve({ ok: true, value: urls.map(url => ({ url })) }),
    search,
    setIndexes,
  })
  expect((await view.findByRole('alert')).textContent).toContain(message)
  const gear = view.getByRole('button', { name: en.sourceSettings })
  expect(view.getAllByText(index).length).toBeGreaterThan(0)
  fireEvent.click(view.getByRole('button', { name: en.remove }))
  await view.findByText(en.emptyIndex)
  expect(setIndexes).toHaveBeenNthCalledWith(1, [])
  expect(view.queryAllByText(index)).toHaveLength(0)
  expect(gear.getAttribute('aria-expanded')).toBe('true')

  const address = view.getByRole('textbox', { name: en.newSource })
  fireEvent.change(address, { target: { value: replacement } })
  fireEvent.click(view.getByRole('button', { name: en.add }))
  await view.findByText('Registry workflow')
  expect(setIndexes).toHaveBeenNthCalledWith(2, [replacement])
  expect(search).toHaveBeenLastCalledWith(replacement, expect.objectContaining({ offset: 0 }))
  expect(view.queryByRole('alert')).toBeNull()
})

it('keeps the source form and retry available when the saved list cannot be read', async () => {
  const replacement = 'https://new.example/market/index.json'
  const message = 'Index settings are unavailable'
  let urls: string[] = []
  const listIndexes = vi.fn<Market['listIndexes']>(() => Promise.resolve({ ok: true, value: urls.map(url => ({ url })) }))
    .mockRejectedValueOnce(new Error('Index settings could not be listed'))
    .mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', message, {}) })
  const setIndexes = vi.fn<Market['setIndexes']>((next) => {
    urls = next
    return Promise.resolve({ ok: true, value: undefined })
  })
  const search = vi.fn<Market['search']>(url => Promise.resolve({ ok: true, value: page(url) }))
  const { view } = await mountCatalog({ listIndexes, setIndexes, search })
  await view.findByText(en.sourcesUnavailable)
  expect(view.queryByText(en.noSources)).toBeNull()
  fireEvent.click(view.getByRole('button', { name: en.retry }))
  await view.findByText(en.loadFailed + ' ' + message)
  expect(search).not.toHaveBeenCalled()

  const address = view.getByRole('textbox', { name: en.newSource })
  fireEvent.change(address, { target: { value: replacement } })
  fireEvent.click(view.getByRole('button', { name: en.add }))
  await view.findByText('Registry workflow')
  expect(setIndexes).toHaveBeenCalledExactlyOnceWith([replacement])
  expect(view.queryByRole('alert')).toBeNull()
})
