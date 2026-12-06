// Where the list of boards stands: at the top, with every project and every board, or in one
// project, with only what is in it. Work, the rowing club and fun can each be a project at the
// top, and standing in one is the mode. Each device remembers where its list stood, the pen's
// and the stage's apart, and a project's own link opens the list standing there, so the link
// can be kept as an icon on the iPad's home screen.

import { useCallback, useState } from 'react'
import { assert } from '../shared/assert'
import { project_id_pattern } from '../shared/board_project'
import type { Role } from '../shared/constants'

const stand_param = 'in'

// A project's own link: the page of the role, standing in the project.
export function project_href(role: Role, id: string): string {
  assert(project_id_pattern.test(id), 'a project id is well formed')
  return `${role === 'draw' ? '/draw' : '/'}?${stand_param}=${id}`
}

export function use_stand(role: Role): [string | null, (id: string | null) => void] {
  const key = `tldraw-sync.stand.${role}`
  const [stand, stand_set_raw] = useState<string | null>(() => stand_first(key))
  const stand_set = useCallback(
    (id: string | null) => {
      assert(id === null || project_id_pattern.test(id), 'the list stands in a project or none')
      stand_set_raw(id)
      stand_store(key, id)
    },
    [key],
  )
  return [stand, stand_set]
}

// A project's link names where to stand, and is remembered as if the person had gone there.
function stand_first(key: string): string | null {
  const linked = new URLSearchParams(window.location.search).get(stand_param)

  if (linked !== null && project_id_pattern.test(linked)) {
    stand_store(key, linked)
    return linked
  }

  try {
    const stored = window.localStorage.getItem(key)
    return stored !== null && project_id_pattern.test(stored) ? stored : null
  } catch {
    return null
  }
}

function stand_store(key: string, id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, id)
  } catch {
    // Private browsing may refuse storage; the list still stands there for this visit.
  }
}
