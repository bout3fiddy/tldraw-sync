import { useEffect, useState, type ReactNode } from 'react'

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

type NoticeProps = { text: string; floating?: boolean; icon?: ReactNode }

// A floating notice may lead with an icon on a disc of its own; the words carry the meaning.
export function Notice({ text, floating = false, icon }: NoticeProps) {
  return (
    <p className={floating ? 'notice notice--floating' : 'notice'} role="status">
      {icon && <span className="notice__icon">{icon}</span>}
      {text}
    </p>
  )
}
