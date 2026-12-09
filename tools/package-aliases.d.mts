export const validPackageId: RegExp
export const packageAliases: { find: RegExp; replacement: string }[]
export function resolvePackageEntry(specifier: string): string | undefined
