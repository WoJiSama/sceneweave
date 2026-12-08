import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, extname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = resolve(root, 'src')
const sourceRelative = path => relative(sourceRoot, path).replaceAll('\\', '/')
const allowedPackages = new Set(['zod', 'fflate', 'polygon-clipping'])
const v2CorePackages = new Set(['zod', 'earcut', 'polygon-clipping'])
const v2ThreePackages = new Set(['three', 'earcut', 'polygon-clipping', 'zod'])
const isThreeSpecifier = specifier => specifier === 'three' || specifier.startsWith('three/')
// This helper is shared by workspace and storage tests.
// Production modules must never acquire that dependency through the helper.
const testSupport = new Set(['application/workspace/test-fixtures'])
const files = []
async function walk(folder) {
  if (!existsSync(folder)) return
  for (const item of await readdir(folder, { withFileTypes: true })) {
    const path = resolve(folder, item.name)
    if (item.isDirectory()) await walk(path)
    else if (['.ts', '.tsx'].includes(extname(path)) && !/\.test\.tsx?$/.test(path)
      && !testSupport.has(sourceRelative(path).replace(/\.tsx?$/, ''))) files.push(path)
  }
}
for (const layer of ['shared', 'application', 'v2']) await walk(resolve(sourceRoot, layer))

function checkV2Import(fromRel, specifier, targetPath) {
  const parts = fromRel.split('/')
  const sub = parts[1] // core | packs | render | compat | studio | exporters
  const targetParts = targetPath ? targetPath.split('/') : null
  const isV2Target = targetParts?.[0] === 'v2'
  const targetSub = isV2Target ? targetParts[1] : null

  if (sub === 'core') {
    if (targetPath) return isV2Target && targetSub === 'core'
    return v2CorePackages.has(specifier)
  }
  if (sub === 'packs') {
    const packName = parts[2]
    if (targetPath) {
      if (!isV2Target) return false
      if (targetSub === 'core') return true
      return targetSub === 'packs' && targetParts[2] === packName
    }
    return isThreeSpecifier(specifier) || v2CorePackages.has(specifier)
  }
  if (sub === 'render') {
    const engine = parts[2] // e.g. 'three'
    if (targetPath) {
      if (!isV2Target) return false
      return targetSub === 'core' || (targetSub === 'render' && targetParts[2] === engine)
    }
    return isThreeSpecifier(specifier) || v2ThreePackages.has(specifier)
  }
  if (sub === 'compat') {
    // Single explicit read-only bridge from frozen legacy v1 into v2 core.
    if (targetPath) {
      if (isV2Target) return targetSub === 'core' || targetSub === 'compat'
      return targetParts[0] === 'shared' || targetParts[0] === 'application' || targetParts[0] === 'platform'
    }
    return true
  }
  if (sub === 'storage') {
    if (targetPath) return isV2Target && (targetSub === 'core' || targetSub === 'storage')
    return specifier === 'dexie' || specifier === 'fflate' || v2CorePackages.has(specifier)
  }
  if (sub === 'studio' || sub === 'exporters') {
    if (targetPath) {
      if (isV2Target) return true
      // Studio & exporters must never couple directly into legacy Workbench or old WebGL oblique renderer.
      if (targetPath.startsWith('editor/main/') || targetPath.startsWith('platform/browser/render/oblique-')) return false
      return true
    }
    return true
  }
  return true
}

// Imports of types obey the same ownership boundary as runtime imports. Ports
// belong to their consumers; the browser composition root supplies adapters.
for (const path of files) {
  const fromRel = sourceRelative(path)
  const layer = fromRel.split('/')[0]
  const syntax = ts.createSourceFile(path, await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const inspect = specifier => {
    const targetPath = specifier.startsWith('.') ? sourceRelative(resolve(dirname(path), specifier)) : null
    if (targetPath && testSupport.has(targetPath.replace(/\.[jt]sx?$/, ''))) throw new Error(`生产模块不能依赖测试夹具：${relative(root, path)} → ${specifier}`)
    let valid = false
    if (layer === 'v2') {
      valid = checkV2Import(fromRel, specifier, targetPath)
    } else {
      const target = targetPath?.split('/')[0]
      valid = target ? target === 'shared' || layer === 'application' && target === 'application' : allowedPackages.has(specifier)
    }
    if (!valid) throw new Error(`架构依赖越界：${relative(root, path)} → ${specifier}`)
  }
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) inspect(node.moduleSpecifier.text)
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) inspect(node.argument.literal.text)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0])) throw new Error(`架构层不接受动态模块路径：${relative(root, path)}`)
      inspect(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(syntax)
}
process.stdout.write(`共享/应用/v2 防火墙依赖边界通过（${files.length} 个源码模块）。\n`)
