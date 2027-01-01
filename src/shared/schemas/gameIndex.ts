import { z } from 'zod'

const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const count = z.number().int().nonnegative()

/** What a segment gives, its SHA-256, then its offset and size in the archive (raw deflate). */
const segment = z.tuple([count, sha256, count, count])
/** The same for a resource of a `.pck`: also its size without padding, and its MD5. */
const resource = z.tuple([count, sha256, count, count, count, z.string().regex(/^[0-9a-f]{32}$/)])

/**
 * `<archive>.index.json.gz`: where each piece of each file is in a game archive, written by the
 * game's `tools/ci/pack_build.py` (ADR 0056).
 */
export const gameIndexSchema = z.object({
  format: z.literal(1),
  version: z.string().min(1),
  archive: z.object({ size: count, sha256 }),
  files: z
    .array(
      z
        .object({
          path: z.string().min(1),
          size: count,
          sha256,
          segments: z.array(z.union([resource, segment]))
        })
        .refine(({ size, segments }) => segments.reduce((sum, [n]) => sum + n, 0) === size, {
          message: 'The segments do not add up to the size of the file'
        })
    )
    .min(1)
})

export type GameIndex = z.infer<typeof gameIndexSchema>
export type GameIndexFile = GameIndex['files'][number]
