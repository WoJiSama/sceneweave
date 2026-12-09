import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, extname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = resolve(root, 'src')
const sourceRelative = path => relative(sourceRoot, path).replaceAll('\\', '/')

const corePackages = new Set(['zod', 'earcut', 'polygon-clipping'])
const threePackages = new Set(['three', 'earcut', 'polygon-clipping', 'zod'])
const storagePackages = new Set(['dexie', 'fflate', 'zod', 'earcut', 'polygon-clipping'])
const isThreeSpecifier = specifier => specifier === 'three' || specifier.startsWith('three/')

const files = []
async function walk(folder) {
  if (!existsSync(folder)) return
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const path = resolve(folder, item.name)
    if (item.isDirectory()) await walk(path)
    else if (['.ts', '.tsx'].includes(extname(path)) && !/\.test\.tsx?$/.test(path)) files.push(path)
  }
}
await walk(resolve(sourceRoot, 'v2'))

function checkV2Import(fromRel, specifier, targetPath) {
  const parts = fromRel.split('/')
  const sub = parts[1] // core | packs | render | storage | exporters | studio
  const targetParts = targetPath ? targetPath.split('/') : null
  const isV2Target = targetParts?.[0] === 'v2'
  const targetSub = isV2Target ? targetParts[1] : null

  if (sub === 'core') {
    if (targetPath) return isV2Target && targetSub === 'core'
    return corePackages.has(specifier)
  }
  if (sub === 'packs') {
    const packName = parts[2]
    if (targetPath) {
      if (!isV2Target) return false
      if (targetSub === 'core') return true
      return targetSub === 'packs' && targetParts[2] === packName
    }
    return isThreeSpecifier(specifier) || corePackages.has(specifier)
  }
  if (sub === 'render') {
    const engine = parts[2] // canvas2d | three
    if (targetPath) {
      if (!isV2Target) return false
      return targetSub === 'core' || (targetSub === 'render' && targetParts[2] === engine)
    }
    if (engine === 'three') return isThreeSpecifier(specifier) || threePackages.has(specifier)
    return corePackages.has(specifier)
  }
  if (sub === 'storage') {
    if (targetPath) return isV2Target && (targetSub === 'core' || targetSub === 'storage')
    return storagePackages.has(specifier)
  }
  if (sub === 'exporters') {
    if (targetPath) {
      return isV2Target && (targetSub === 'core' || targetSub === 'exporters' || targetSub === 'render')
    }
    return isThreeSpecifier(specifier) || storagePackages.has(specifier)
  }
  if (sub === 'generators') {
    if (targetPath) return isV2Target && (targetSub === 'core' || targetSub === 'generators')
    return corePackages.has(specifier)
  }
  if (sub === 'ai') {
    if (targetPath) return isV2Target && (targetSub === 'core' || targetSub === 'ai')
    return corePackages.has(specifier)
  }
  if (sub === 'studio') {
    if (targetPath) return isV2Target || targetPath.endsWith('.css')
    return true
  }
  return false
}

for (const path of files) {
  const fromRel = sourceRelative(path)
  const syntax = ts.createSourceFile(path, await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const inspect = specifier => {
    const targetPath = specifier.startsWith('.') ? sourceRelative(resolve(dirname(path), specifier)) : null
    if (!checkV2Import(fromRel, specifier, targetPath)) {
      throw new Error(`架构依赖越界：${relative(root, path)} → ${specifier}`)
    }
  }
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      inspect(node.moduleSpecifier.text)
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      inspect(node.argument.literal.text)
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0])) {
        throw new Error(`架构层不接受动态模块路径：${relative(root, path)}`)
      }
      inspect(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(syntax)
}

process.stdout.write(`Sceneweave 架构防火墙依赖边界通过（${files.length} 个源码模块）。\n`)
