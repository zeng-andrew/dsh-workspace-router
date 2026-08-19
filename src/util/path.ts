/**
 * Pure path helpers (no Node APIs) so the domain library stays portable.
 * Handles both POSIX (`/`) and Windows (`\`) separators.
 */

/** Returns the final path segment of a POSIX- or Windows-style path. */
export function pathBasename(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx === -1 ? normalized : normalized.slice(idx + 1)
}
