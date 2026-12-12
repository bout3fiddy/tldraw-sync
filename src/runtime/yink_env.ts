// Normalize the public settings once, before the CLI loads its commands. Older services and
// agents still supply TLDRAW_SYNC_* and can outlive an upgrade. A YINK_* setting wins.
export function yink_env(env: NodeJS.ProcessEnv): void {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !/^YINK_[A-Z_]+$/.test(key)) continue
    env[`TLDRAW_SYNC_${key.slice('YINK_'.length)}`] = value
  }
}

yink_env(process.env)
