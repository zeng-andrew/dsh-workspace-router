import { hasCjk } from './tokenizer.js'
import type { ProjectProfile } from '../types.js'

export interface AliasMatch {
  projectId: string
  matchedAlias: string
  exact: boolean
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whole-token containment: the word appears as a standalone token, not inside
 * a longer latin word. CJK aliases are matched as substring (no word chars).
 */
function containsWord(text: string, word: string): boolean {
  if (!word) return false
  if (hasCjk(word)) return text.includes(word)
  const pattern = new RegExp(`(^|[^a-z0-9_])${escapeRegExp(word)}($|[^a-z0-9_])`)
  return pattern.test(text)
}

/**
 * Finds projects whose id or alias explicitly appears in the message.
 * Exact (whole-token) matches are preferred over substring matches.
 */
export function matchAliases(message: string, projects: Iterable<ProjectProfile>): AliasMatch[] {
  const text = message.toLowerCase()
  const exact: AliasMatch[] = []
  const partial: AliasMatch[] = []

  for (const project of projects) {
    const id = project.id.toLowerCase()
    if (containsWord(text, id)) {
      exact.push({ projectId: project.id, matchedAlias: project.id, exact: true })
      continue
    }
    for (const alias of project.aliases) {
      const normalized = alias.toLowerCase()
      if (!normalized) continue
      if (containsWord(text, normalized)) {
        exact.push({ projectId: project.id, matchedAlias: alias, exact: true })
        break
      }
      if (text.includes(normalized)) {
        partial.push({ projectId: project.id, matchedAlias: alias, exact: false })
        break
      }
    }
  }

  return [...exact, ...partial]
}
