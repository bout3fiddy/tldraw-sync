import { useEffect, useState } from 'react'

const notice_ms = 4000

export function use_notice(): [string, (text: string) => void] {
  const [notice, notice_set] = useState('')
  useEffect(() => {
    if (!notice) return

    const timer = window.setTimeout(() => notice_set(''), notice_ms)
    return () => window.clearTimeout(timer)
  }, [notice])
  return [notice, notice_set]
}

export function Notice({ text, floating = false }: { text: string; floating?: boolean }) {
  return (
    <p className={floating ? 'notice notice--floating' : 'notice'} role="status">
      {text}
    </p>
  )
}
