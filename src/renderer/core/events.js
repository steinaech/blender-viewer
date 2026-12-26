export const events = Object.freeze({
  open: 'root:open', root: 'root:changed', refreshTree: 'tree:refresh',
  scan: 'tree:scanned', busy: 'tree:busy', toggleTree: 'tree:toggle',
  toggleInspector: 'inspector:toggle', scene: 'model:scene',
  objectSelected: 'scene:object-selected',
  toggleWireframe: 'view:wireframe-toggle', wireframeChanged: 'view:wireframe-changed',
  selected: 'model:selected', loading: 'model:loading', progress: 'model:progress',
  ready: 'model:ready', failed: 'model:failed', cleared: 'model:cleared',
  issues: 'issues:changed', toggleIssues: 'issues:toggle', settings: 'settings:open',
  frameModel: 'camera:frame', resetView: 'camera:reset',
  lost: 'context:lost', restored: 'context:restored'
});
