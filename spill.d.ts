import type { SpillStorage } from './index.js'

export type TempDirSpillOptions = {
  /** Default: the system temporary directory. */
  parentDir?: string
  /** Limit on bytes stored at once. Default: no limit. */
  maxBytes?: number
}

/** Temporary-file storage for `compareJsonlStreams`. Each comparison gets a private directory that is deleted afterwards. */
export function createTempDirSpill(options?: TempDirSpillOptions): SpillStorage

/**
 * Delete directories left behind by a killed process, and return how many were deleted.
 * Leftovers are never read. Choose an age longer than your longest comparison.
 */
export function removeStaleSpillDirs(options: { parentDir?: string; olderThanMs: number }): Promise<number>
