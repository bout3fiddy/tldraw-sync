// No executable, prompt template or transport settings cross the control boundary.
const thread_pattern = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
export const wake_thread_valid = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 36 && thread_pattern.test(v)

export const wake_actions = ['enable', 'status', 'disable'] as const
export type WakeAction = (typeof wake_actions)[number]
