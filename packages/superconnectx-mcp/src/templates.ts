import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DeviceTemplate } from './types.js'
import { normalizeTemplate, type TemplateLoadResult } from './template-schema.js'
export { templateSchema, normalizeTemplate, type TemplateLoadResult } from './template-schema.js'

export class TemplateRegistry {
  private readonly items = new Map<string, DeviceTemplate>()

  register(value: unknown, fallbackId?: string): DeviceTemplate {
    const template = normalizeTemplate(value, fallbackId)
    const current = this.items.get(template.id)
    if (current && template.version < current.version) {
      throw new Error(`Template version must not decrease: ${template.id}`)
    }
    this.items.set(template.id, template)
    return template
  }

  async loadDirectory(directory: string): Promise<TemplateLoadResult> {
    const result: TemplateLoadResult = { loaded: [], skipped: [] }
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
      throw error
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue
      const file = join(directory, entry.name)
      try {
        const stem = entry.name.replace(/\.json$/i, '').toLowerCase()
        const slug = stem.replace(/[^a-z0-9._-]/g, '-').replace(/^-+|-+$/g, '')
        const hash = Buffer.from(stem).toString('hex').slice(0, 8)
        const fallbackId = `${slug || 'device'}-${hash}`.replace(/^[^a-z0-9]+/, 'device-')
        const template = this.register(JSON.parse(await readFile(file, 'utf8')), fallbackId)
        result.loaded.push({ file, id: template.id, version: template.version })
      } catch (error) {
        result.skipped.push({
          file,
          reason: error instanceof Error ? error.message : String(error)
        })
      }
    }
    return result
  }

  list(): Array<Pick<DeviceTemplate, 'id' | 'version' | 'name' | 'description'>> {
    return [...this.items.values()].map(({ id, version, name, description }) => ({
      id,
      version,
      name,
      description
    }))
  }

  get(id: string): DeviceTemplate | undefined {
    return this.items.get(id)
  }
}
