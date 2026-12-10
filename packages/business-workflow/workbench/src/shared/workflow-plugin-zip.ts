/** UTF-8 ZIP32 with the STORE method for the small generated plugin bundle. */
import type { WorkflowPluginFiles } from './workflow-plugin-export.ts'

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Encode the generated files as an uncompressed ZIP archive.
 * @param bundle - validated package scaffold from the shared generator.
 * @returns bytes containing local entries, central directory, and end record.
 */
export function zipWorkflowPlugin(bundle: WorkflowPluginFiles): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  const entries = Object.entries(bundle.files).map(([name, contents]) => {
    const path = encoder.encode(bundle.directory + '/' + name), data = encoder.encode(contents)
    return { path, data, crc: crc32(data) }
  })
  const localBytes = entries.reduce((total, { path, data }) => total + 30 + path.length + data.length, 0)
  const directoryBytes = entries.reduce((total, { path }) => total + 46 + path.length, 0)
  const bytes = new Uint8Array(localBytes + directoryBytes + 22)
  const view = new DataView(bytes.buffer)
  const word = (offset: number, value: number) => { view.setUint16(offset, value, true) }
  const dword = (offset: number, value: number) => { view.setUint32(offset, value, true) }
  let local = 0, central = localBytes
  for (const { path, data, crc } of entries) {
    dword(local, 0x04034b50)
    word(local + 4, 20)
    word(local + 6, 0x0800)
    word(local + 12, 33)
    dword(local + 14, crc)
    dword(local + 18, data.length)
    dword(local + 22, data.length)
    word(local + 26, path.length)
    bytes.set(path, local + 30)
    bytes.set(data, local + 30 + path.length)

    dword(central, 0x02014b50)
    word(central + 4, 20)
    word(central + 6, 20)
    word(central + 8, 0x0800)
    word(central + 14, 33)
    dword(central + 16, crc)
    dword(central + 20, data.length)
    dword(central + 24, data.length)
    word(central + 28, path.length)
    dword(central + 42, local)
    bytes.set(path, central + 46)
    central += 46 + path.length
    local += 30 + path.length + data.length
  }
  dword(central, 0x06054b50)
  word(central + 8, entries.length)
  word(central + 10, entries.length)
  dword(central + 12, directoryBytes)
  dword(central + 16, localBytes)
  return bytes
}
