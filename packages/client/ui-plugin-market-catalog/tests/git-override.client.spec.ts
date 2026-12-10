/** Git catalog installs retain the index's pinned commit and package path. */
import { describe, expect, it } from 'vitest'
import { applyGitInstallOverride, normalizeGitRepositoryUrl, resolveGitInstallOverride } from '../src/client/git-override.ts'

const pin = 'c'.repeat(40)
const suffix = '#' + pin + '&path:/packages/workflow%20plugin'
const spec = 'git+https://original.example/infra/plugins.git' + suffix
const settings = { useIndexRepository: true, repositoryUrl: '' }

describe('catalog Git repositories', () => {
  it('leaves the original installation target when override is disabled', () => {
    expect(applyGitInstallOverride(spec, 'git+https://mirror.example/infra/plugins.git', { ...settings, useIndexRepository: false }))
      .toBe(spec)
  })

  it.each([
    ['git+https://mirror.example/infra/plugins.git?path=market%2Findex.json&ref=release%2Fstable', 'https://mirror.example/infra/plugins.git'],
    ['git+http://git.example:8080/infra/plugins.git', 'http://git.example:8080/infra/plugins.git'],
    ['git+ssh://git@git.example:2222/infra/plugins.git?ref=main', 'ssh://git@git.example:2222/infra/plugins.git'],
  ])('takes the remote from the first Git index and preserves the pin (%s)', (index, repository) => {
    expect(resolveGitInstallOverride(index, settings)).toBe(repository)
    expect(applyGitInstallOverride(spec, index, settings)).toBe('git+' + repository + suffix)
  })

  it.each([true, false])('uses a custom repository regardless of the automatic switch (%s)', (useIndexRepository) => {
    const index = 'git+https://mirror.example/infra/plugins.git'
    expect(applyGitInstallOverride(spec, index, { useIndexRepository, repositoryUrl: ' ssh://git@git.example/team/release.git ' }))
      .toBe('git+ssh://git@git.example/team/release.git' + suffix)
    expect(applyGitInstallOverride('git+https://origin.example/team/root.git#' + pin, index, {
      useIndexRepository, repositoryUrl: 'https://mirror.example/team/root.git',
    })).toBe('git+https://mirror.example/team/root.git#' + pin)
  })

  it.each(['@ztt/workflow@1.0.0', 'git+https://original.example/infra/plugins.git', 'git+https://original.example/infra/plugins.git#latest'])(
    'leaves npm or unpinned targets alone (%s)', (other) => {
      expect(applyGitInstallOverride(other, 'git+https://mirror.example/infra/plugins.git', settings)).toBe(other)
    },
  )

  it('ignores non-Git indexes and invalid manual overrides', () => {
    expect(applyGitInstallOverride(spec, 'https://mirror.example/infra/index.json', settings)).toBe(spec)
    expect(applyGitInstallOverride(spec, 'git+https://mirror.example/infra/plugins.git', { ...settings, repositoryUrl: 'file:///plugins' }))
      .toBe(spec)
  })

  it.each([
    'ftp://git.example/org/plugins.git', 'git@git.example:org/plugins.git', 'https:/git.example/org/plugins.git',
    'https://token@git.example/org/plugins.git', 'ssh://git:password@git.example/org/plugins.git',
    'https://git.example/org/plugins.git#', 'https://git.example/org/plugins.git?token=secret', 'ssh://git.example',
  ])('rejects a malformed, unsafe or incomplete custom address (%s)', (input) => {
    expect(normalizeGitRepositoryUrl(input)).toBeUndefined()
  })
})
