import type { ExporterPlugin, ThemePack3D } from './pack.js'

export class PackRegistry<TThree = unknown, TObject = unknown, TTexture = unknown> {
  private readonly packs = new Map<string, ThemePack3D<TThree, TObject, TTexture>>()
  private readonly exporters = new Map<string, ExporterPlugin>()

  registerPack(pack: ThemePack3D<TThree, TObject, TTexture>): void {
    if (this.packs.has(pack.id)) throw new Error(`Theme pack already registered: ${pack.id}`)
    this.packs.set(pack.id, pack)
  }

  getPack(id: string): ThemePack3D<TThree, TObject, TTexture> | undefined {
    return this.packs.get(id)
  }

  listPacks(): ThemePack3D<TThree, TObject, TTexture>[] {
    return [...this.packs.values()]
  }

  registerExporter(exporter: ExporterPlugin): void {
    if (this.exporters.has(exporter.id)) throw new Error(`Exporter already registered: ${exporter.id}`)
    this.exporters.set(exporter.id, exporter)
  }

  getExporter(id: string): ExporterPlugin | undefined {
    return this.exporters.get(id)
  }

  listExporters(): ExporterPlugin[] {
    return [...this.exporters.values()]
  }

  disposeAll(): void {
    const packs = this.listPacks()
    this.packs.clear()
    this.exporters.clear()
    const failures: unknown[] = []
    for (const pack of packs) {
      try {
        pack.disposeTextures()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Theme pack disposal failed')
  }
}
