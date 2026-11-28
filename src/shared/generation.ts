// A public precondition, never a credential. The prefix versions the native write contract.
export const generation_header = 'x-board-generation'
export const generation_valid = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 35 && /^n1-[0-9a-f]{32}$/.test(value)

export function generation_headers(generation?: string | null): Record<string, string> {
  return generation ? { [generation_header]: generation } : {}
}
