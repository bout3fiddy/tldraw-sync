// The flagged features, as the server holds them (shared/features.ts): which are on, for the
// page to show or leave out, and the refusal every route of a feature switched off answers
// with, so no route of its own need ask. Read from this computer's switches at each asking.

import path from 'node:path'
import { features_switched } from '../cli/features_kept'
import { assert } from '../shared/assert'
import { feature_of_route, feature_on, features_now } from '../shared/features'
import { body_discard, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export const features_path = '/api/features'

// `home` is where the boards' folders are, or null where none are served.
export async function features_route(request: Request, home: string | null): Promise<Response> {
  assert(new URL(request.url).pathname === features_path, 'only the features route comes here')

  if (request.method !== 'GET') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use GET to read the features.')
  }

  const now = features_now(features_switched(home))
  assert(Object.keys(now).length > 0, 'a build with this route has a flagged feature')
  return json_no_store({ features: now })
}

// Whether a route belongs to a feature that is switched off. The app's own routes never do.
export function feature_closed(pathname: string, home: string | null): boolean {
  assert(pathname.startsWith('/'), 'a route is a path')
  assert(home === null || path.isAbsolute(home), 'the switches are in a definite place')
  const feature = feature_of_route(pathname)
  return feature !== null && !feature_on(feature, features_switched(home))
}

// The answer of every route of a feature that is switched off: as a route that is not there,
// with the command that brings it back.
export async function feature_refusal(request: Request, pathname: string): Promise<Response> {
  const feature = feature_of_route(pathname)
  assert(feature !== null, 'only a flagged route is refused for its feature')
  assert(pathname.startsWith('/api/'), "a flagged route is the api's")
  await body_discard(request)
  const command = `tldraw-sync feature-on --name ${feature}`
  return json_error(404, 'feature_off', `This computer has ${feature} switched off: ${command}.`)
}
