import { fileURLToPath } from 'node:url'
import config from '../tsconfig.json' with { type: 'json' }

// TypeScript wildcards can capture slashes. Each runtime wildcard represents one directory.
const packageId = /[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9][a-z0-9_-]*)*/.source
export const validPackageId = new RegExp(`^${packageId}$`)

export const packageAliases = Object.entries(config.compilerOptions.paths)
  .filter(([name]) => name.startsWith('@sceneweave/'))
  .map(([name, [entry]]) => {
    const literals = name.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const target = fileURLToPath(new URL(`../${entry}`, import.meta.url)).replaceAll('\\', '/')
    return {
      find: new RegExp(`^${literals.join(`(${packageId})`)}$`),
      replacement: target.replaceAll('$', () => '$$').replace('*', '$1'),
    }
  })

export function resolvePackageEntry(specifier) {
  const alias = packageAliases.find(({ find }) => find.test(specifier))
  return alias && specifier.replace(alias.find, alias.replacement)
}
