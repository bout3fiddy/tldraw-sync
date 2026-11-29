// Names select only a socket in the local operator's private directory.
export const wake_receiver_valid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value)

export const wake_actions = ['enable', 'status', 'disable'] as const
export type WakeAction = (typeof wake_actions)[number]
