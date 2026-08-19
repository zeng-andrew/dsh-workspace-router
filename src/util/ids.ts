export type IdGenerator = () => string

/** A clock returning an ISO-8601 timestamp string. */
export type Clock = () => string

/** Returns a collision-resistant id with a readable prefix (no Node APIs). */
export function randomId(prefix: string): IdGenerator {
  return () => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** Returns a deterministic, incrementing id — useful for tests and short-lived runs. */
export function sequentialId(prefix: string, start = 1): IdGenerator {
  let n = start
  return () => `${prefix}_${n++}`
}

/** Default clock: current time as ISO-8601. */
export const isoClock: Clock = () => new Date().toISOString()
