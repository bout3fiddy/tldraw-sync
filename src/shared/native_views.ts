// How a native board keeps the views of a drawing that had them on its Agent canvas. Every
// element of every view is one ordinary record of the shared scene, with the id it had: a view
// leaves records out of what a device shows, never out of the scene. The controls are on the
// document record's meta, under `view_controls_key`, as a scene gives them. A shape shown only
// in some views, or answering a tap, says so on its own meta under `view_shape_key`, in the
// words of the scene it came from.
//
// The view a device shows is that device's alone (`src/client/native_views.ts`): it is never
// sent, saved or published, so choosing one writes nothing, and an edit made in one view is the
// same edit in every other. Native edits validate these references but never choose a view.

export const view_controls_key = 'view_controls'
export const view_shape_key = 'view'
