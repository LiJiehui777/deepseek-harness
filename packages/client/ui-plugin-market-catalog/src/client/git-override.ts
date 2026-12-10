/** Browser-local Git download preferences for the plugin catalog. */

/** A custom repository takes precedence over automatic discovery from the index source. */
export interface GitInstallOverride {
  readonly useIndexRepository: boolean
  readonly repositoryUrl: string
}

const key = 'dsh.plugin-market.git-install-override'
const defaults: GitInstallOverride = { useIndexRepository: false, repositoryUrl: '' }
const repositoryAddress = /^(?:https?|ssh):\/\/[^/\\]/iu
const pinnedTarget = /^#[a-f0-9]{40}(?:&path:\/[^&#\r\n]*)?$/iu
const sshUser = /^[a-z0-9_][a-z0-9_.-]*$/iu

/**
 * Normalize a Git download repository entered by an operator.
 * @param input - an HTTP(S) or SSH address with its repository path.
 * @returns the canonical address, or undefined for unsupported or invalid input.
 */
export function normalizeGitRepositoryUrl(input: string): string | undefined {
  const text = input.trim()
  if (text.length > 2048 || !repositoryAddress.test(text) || /[\s\\?#]/u.test(text)) return undefined
  const url = URL.parse(text)
  if (!url?.hostname || url.pathname === '' || url.pathname === '/' || url.password !== '') return undefined
  if (url.username !== '' && (url.protocol !== 'ssh:' || !sshUser.test(url.username))) return undefined
  return url.href
}

/**
 * Resolve the repository that the catalog currently uses for pinned Git downloads.
 * @param activeIndexUrl - the active first index source, when one is configured.
 * @param config - the operator's local settings.
 * @returns the preferred repository, or undefined when downloads use their original sources.
 */
export function resolveGitInstallOverride(activeIndexUrl: string | null, config: GitInstallOverride): string | undefined {
  if (config.repositoryUrl.trim() !== '') return normalizeGitRepositoryUrl(config.repositoryUrl)
  if (!config.useIndexRepository || !activeIndexUrl?.startsWith('git+')) return undefined
  const text = activeIndexUrl.slice(4)
  if (!repositoryAddress.test(text) || text.includes('#')) return undefined
  const address = URL.parse(text)
  if (!address) return undefined
  address.search = ''
  return normalizeGitRepositoryUrl(address.href)
}

/**
 * Substitute the download repository for an exact Git installation target.
 * @param spec - version-pinned installation spec from the market.
 * @param activeIndexUrl - active first index address.
 * @param config - browser-local override settings.
 * @returns the original spec or a Git URL with the same commit and package path.
 */
export function applyGitInstallOverride(spec: string, activeIndexUrl: string | null, config: GitInstallOverride): string {
  if (!spec.startsWith('git+')) return spec
  const hash = spec.indexOf('#')
  if (hash === -1 || !pinnedTarget.test(spec.slice(hash))) return spec
  const repository = resolveGitInstallOverride(activeIndexUrl, config)
  return repository === undefined ? spec : 'git+' + repository + spec.slice(hash)
}

/**
 * Restore the browser's last valid override configuration.
 * @returns validated local preferences, with automatic override off by default.
 */
export function readGitInstallOverride(): GitInstallOverride {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!saved || typeof saved !== 'object') return defaults
    const input = 'repositoryUrl' in saved && typeof saved.repositoryUrl === 'string' ? saved.repositoryUrl.trim() : ''
    const repositoryUrl = input === '' ? '' : normalizeGitRepositoryUrl(input)
    if (repositoryUrl === undefined) return defaults
    return { useIndexRepository: 'useIndexRepository' in saved && saved.useIndexRepository === true, repositoryUrl }
  } catch (_storageUnavailable) {
    return defaults
  }
}

/**
 * Persist a valid preference while leaving its in-memory value usable on storage failure.
 * @param config - the settings currently displayed to the user.
 */
export function rememberGitInstallOverride(config: GitInstallOverride): void {
  const entered = config.repositoryUrl.trim()
  const repositoryUrl = entered === '' ? '' : normalizeGitRepositoryUrl(entered)
  if (repositoryUrl === undefined) return
  try {
    localStorage.setItem(key, JSON.stringify({ ...config, repositoryUrl }))
  } catch (_storageUnavailable) {
    // The current catalog still holds the preference in memory.
  }
}
