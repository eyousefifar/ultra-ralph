import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { UiScreenshotResultT } from '../../shared/contracts/ui'
import { HarnessWindowError } from './policy'

export interface ScreenshotArtifactInput {
  artifactDir: string
  windowId: string
  png: Buffer
  width: number
  height: number
}

/** Write `<artifactDir>/<windowId>/screenshot.png` and describe the artifact. */
export async function writeScreenshotArtifact(
  input: ScreenshotArtifactInput,
): Promise<UiScreenshotResultT['artifact']> {
  const dir = join(input.artifactDir, input.windowId)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'screenshot.png'), input.png)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'artifact write failed'
    throw new HarnessWindowError('host_error', message.slice(0, 300))
  }

  return {
    name: 'screenshot.png',
    mediaType: 'image/png',
    sha256: createHash('sha256').update(input.png).digest('hex'),
    handle: `artifact://${input.windowId}/screenshot.png`,
    ...(input.width > 0 ? { width: input.width } : {}),
    ...(input.height > 0 ? { height: input.height } : {}),
  }
}
