/** Validate fixed action parameters at editor, import, and execution boundaries. */

/** Stable action ids shared by registration, draft import, and execution. */
export const workflowActionId = /^[a-z0-9][a-z0-9._-]{1,127}$/u

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor'])
const credentialKeys = new Set(['authorization', 'proxyauthorization', 'token', 'accesstoken', 'refreshtoken', 'apikey',
  'password', 'passwd', 'secret', 'clientsecret', 'privatekey', 'secretkey', 'credential', 'credentials', 'cookie', 'setcookie'])

/**
 * Reject unsafe property names and credential fields in persisted workflow data.
 * @param value - a parsed JSON value.
 * @throws when a field belongs in the connector's account configuration.
 */
export function assertWorkflowDataFields(value: unknown): void {
  const pending: unknown[] = [value]
  while (pending.length) {
    const next = pending.pop()
    if (next === null || typeof next !== 'object') continue
    for (const [key, nested] of Object.entries(next)) {
      if (forbiddenKeys.has(key) || credentialKeys.has(key.toLowerCase().replace(/[^a-z0-9]/gu, ''))) {
        throw new Error('WORKFLOW_CREDENTIAL_FIELD_FORBIDDEN')
      }
      pending.push(nested)
    }
  }
}

/**
 * Read a bounded object of fixed node parameters.
 * @param text - editor JSON. Empty text selects the usual input binding.
 * @returns the configured parameters, or undefined for an empty field.
 */
export function parseActionParams(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined
  if (text.length > 16384) throw new Error('WORKFLOW_ACTION_PARAMS_INVALID')
  const value: unknown = JSON.parse(text)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('WORKFLOW_ACTION_PARAMS_INVALID')
  assertWorkflowDataFields(value)
  return value as Record<string, unknown>
}
