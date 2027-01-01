import { z } from 'zod'

/** A SHA-256 in hexadecimal, compared in lower case. */
const sha256 = z
  .string()
  .regex(/^[0-9a-f]{64}$/i)
  .transform((hash) => hash.toLowerCase())

const size = z.number().int().positive()

const platformArchive = z
  .object({
    archive: z.string(),
    size,
    sha256,
    parts: z.array(z.object({ url: z.string().regex(/^https:\/\//), size, sha256 })).min(1),
    // The archive's index (ADR 0056): a release without one is downloaded whole
    index: z.object({ url: z.string().regex(/^https:\/\//), size, sha256 }).optional()
  })
  .refine(({ size, parts }) => parts.reduce((sum, part) => sum + part.size, 0) === size, {
    message: 'The parts do not add up to the size of the archive'
  })

/** `manifest.json` of a game release: its archive in parts, per platform (ADR 0054). */
export const gameManifestSchema = z.object({
  version: z.string().min(1),
  platforms: z.object({
    linux: platformArchive.optional(),
    windows: platformArchive.optional(),
    macos: platformArchive.optional()
  })
})

export type GameManifest = z.infer<typeof gameManifestSchema>

/** A platform's name in the game releases. */
export type GamePlatform = keyof GameManifest['platforms']
