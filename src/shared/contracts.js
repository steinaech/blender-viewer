/**
 * Shared JSDoc contracts for Electron main, preload, and renderer.
 * No runtime code lives here so it can be imported safely across all processes.
 */

/** @typedef {'blend' | 'glb' | 'gltf'} ModelFormat */
/** @typedef {'error' | 'warning' | 'info'} IssueSeverity */
/** @typedef {'blender' | 'exporter' | 'loader' | 'cache' | 'asset' | 'app'} IssueSource */
/** @typedef {'open-blender-settings' | 'rescan'} IssueAction */

/**
 * @typedef {Object} Issue
 * @property {string} code
 * @property {IssueSeverity} severity
 * @property {IssueSource} source
 * @property {string} message
 * @property {string} [detail]
 * @property {string} [resource]
 * @property {number} [count]
 * @property {IssueAction} [action]
 */

/**
 * @typedef {Object} RootInfo
 * @property {string} name
 * @property {string} displayPath
 */

/**
 * @typedef {Object} TreeDirNode
 * @property {'dir'} kind
 * @property {string} name
 * @property {string} relPath
 * @property {TreeNode[]} children
 */

/**
 * @typedef {Object} TreeFileNode
 * @property {'file'} kind
 * @property {string} name
 * @property {string} relPath
 * @property {ModelFormat} format
 * @property {number} sizeBytes
 */

/** @typedef {TreeDirNode | TreeFileNode} TreeNode */

/**
 * @typedef {Object} TreeScanResult
 * @property {TreeDirNode | null} root
 * @property {number} modelCount
 * @property {boolean} truncated
 * @property {string[]} skipped
 * @property {Issue[]} [warnings]
 */

/**
 * @typedef {'cache-check' | 'starting-blender' | 'opening' | 'auditing' | 'exporting' | 'finalizing'} LoadStage
 */

/**
 * @typedef {Object} LoadProgress
 * @property {string} requestId
 * @property {LoadStage} stage
 */

/**
 * @typedef {Object} ModelLoadReady
 * @property {string} requestId
 * @property {'ready'} status
 * @property {string} assetId
 * @property {string} url
 * @property {ModelFormat} format
 * @property {boolean} fromCache
 * @property {Issue[]} issues
 */

/**
 * @typedef {Object} ModelLoadFailed
 * @property {string} requestId
 * @property {'failed'} status
 * @property {Issue[]} issues
 */

/**
 * @typedef {Object} ModelLoadCancelled
 * @property {string} requestId
 * @property {'cancelled'} status
 */

/** @typedef {ModelLoadReady | ModelLoadFailed | ModelLoadCancelled} ModelLoadResult */

/**
 * @typedef {Object} BlenderStatus
 * @property {boolean} found
 * @property {string | null} path
 * @property {string | null} version
 * @property {'override' | 'path' | 'registry' | 'search' | 'none'} source
 * @property {string} [error]
 */

/**
 * @typedef {Object} UiSettings
 * @property {number} treePaneWidth
 * @property {number} inspectorPaneWidth
 * @property {number} inspectorSplitRatio
 */

/**
 * @typedef {Object} ModelLoadRequest
 * @property {string} relPath
 * @property {string} requestId
 */

/**
 * @typedef {Object} ViewerApi
 * @property {() => Promise<RootInfo | null>} pickRootFolder
 * @property {() => Promise<RootInfo | null>} restoreLastRoot
 * @property {(cb: (root: RootInfo) => void) => () => void} onRootOpened
 * @property {() => Promise<TreeScanResult>} scanTree
 * @property {(req: ModelLoadRequest) => Promise<ModelLoadResult>} loadModel
 * @property {(requestId: string) => Promise<void>} cancelLoad
 * @property {(assetId: string) => Promise<void>} releaseAsset
 * @property {(cb: (p: LoadProgress) => void) => () => void} onLoadProgress
 * @property {() => Promise<BlenderStatus>} getBlenderStatus
 * @property {() => Promise<BlenderStatus>} pickBlenderExecutable
 * @property {() => Promise<BlenderStatus>} clearBlenderOverride
 * @property {() => Promise<UiSettings>} getUiSettings
 * @property {(patch: Partial<UiSettings>) => Promise<UiSettings>} setUiSettings
 */

export {};
