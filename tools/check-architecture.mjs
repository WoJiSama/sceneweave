import { readFile, readdir } from 'node:fs/promises'
import { posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { resolvePackageEntry, validPackageId } from './package-aliases.mjs'

const sourceRoot = fileURLToPath(new URL('../src/v2/', import.meta.url))
function publicEntry(specifier) {
  const entry = resolvePackageEntry(specifier)
  return entry && relative(sourceRoot, entry).replaceAll('\\', '/').replace(/\.ts$/, '.js')
}
const glbEntry = 'exporters/glb-exporter.js'
const homeIndexEntry = 'storage/home-index.js'
// Home metadata can name example projects. Loading, tools and rendering
// must operate on the same fields when an author renames any one of them.
const reservedShowcase = /(?:^|[^a-z0-9])(?:sky[-_]?island|atlantis|cliff[-_]?fortress|canyon[-_]?city)(?:$|[^a-z0-9])|云境浮空城|碧海亚特兰蒂斯|雾岭崖堡|千仞崖城/i
function catalogLiteral(file, node) {
  if (file !== 'studio/studio-showcases.ts' || !ts.isStringLiteralLike(node)) return false
  // The catalog also contains the archive loader. Only top-level static
  // metadata values may name a showcase, never a condition or a call.
  let value = node
  for (;;) {
    const parent = value.parent
    if (ts.isVariableDeclaration(parent)) {
      const list = parent.parent
      return parent.initializer === value && ts.isVariableDeclarationList(list) && !!(list.flags & ts.NodeFlags.Const)
        && ts.isVariableStatement(list.parent) && ts.isSourceFile(list.parent.parent)
    }
    if (!(ts.isArrayLiteralExpression(parent) || ts.isObjectLiteralExpression(parent) ||
      ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isParenthesizedExpression(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === value))) return false
    value = parent
  }
}
const pureLibraries = ['zod', 'earcut', 'polygon-clipping']
const storageLibraries = ['dexie', 'fflate', ...pureLibraries]
const policies = {
  core: { packages: [], external: pureLibraries },
  terrain: { packages: ['core'], external: pureLibraries },
  'render/canvas2d': { packages: ['core', 'terrain'], external: pureLibraries },
  'render/three': { packages: ['core', 'terrain'], external: ['three', ...pureLibraries] },
  packs: { packages: ['core'], external: ['three', ...pureLibraries] },
  storage: { packages: ['core'], external: storageLibraries },
  exporters: { packages: ['core', 'terrain', 'render/canvas2d', 'render/three'], external: ['three', 'meshoptimizer', ...storageLibraries] },
  generators: { packages: ['core', 'terrain'], external: pureLibraries },
  ai: { packages: ['core'], external: pureLibraries },
  extensions: { packages: ['core', 'terrain'], external: ['three', 'react', 'lucide-react', 'zod'] },
  bridges: { packages: ['core', 'terrain', 'exporters', 'render/three'], external: ['fflate', 'three', ...pureLibraries] },
  studio: { packages: '*', external: '*' },
}

function packageOf(file) {
  const [layer, id] = file.split('/')
  const dir = ['render', 'packs', 'extensions', 'bridges'].includes(layer) ? `${layer}/${id}` : layer
  if (!file.startsWith(`${dir}/`)) return undefined
  if (['packs', 'extensions', 'bridges'].includes(layer)) return validPackageId.test(id) ? dir : undefined
  return Object.hasOwn(policies, dir) ? dir : undefined
}

function allowsExternal(policy, specifier) {
  const [name, ...subpath] = specifier.split('/')
  if (specifier.startsWith('src/v2/') || specifier.startsWith('v2/')) return false
  if (policy.external === '*') {
    // Studio may use other npm libraries. Filesystem paths and unknown logical aliases still fail closed.
    return name !== '@sceneweave' && /^(?:node:|@)?[\w-][\w.-]*$/.test(name) &&
      (!name.startsWith('@') || subpath.length > 0) && subpath.every(part => /^[\w-][\w.-]*$/.test(part))
  }
  if (!policy.external.includes(name)) return false
  if (name === 'meshoptimizer') return specifier === 'meshoptimizer/encoder'
  if (!subpath.length) return true
  return ['three', 'react', 'react-dom'].includes(name) && subpath.every(part => /^[\w-][\w.-]*$/.test(part))
}

const platformCalls = new Set(['crypto.randomUUID', 'crypto.getRandomValues', 'Date.now', 'Math.random', 'performance.now', 'structuredClone'])
const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/

export function checkSource(file, text) {
  const owner = packageOf(file)
  if (!owner) throw new Error(`${file}: unknown Sceneweave package`)
  const policy = policies[owner] ?? policies[owner.split('/')[0]]
  const pure = owner === 'core' || owner === 'terrain'
  const syntax = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  function fail(node, reason) {
    const { line, character } = syntax.getLineAndCharacterOfPosition(node.getStart(syntax))
    throw new Error(`${file}:${line + 1}:${character + 1}: ${reason}`)
  }
  function inspect(node, mode) {
    if (!ts.isStringLiteralLike(node)) fail(node, 'module paths must be string literals')
    const specifier = node.text
    if (file === 'storage/home-index.ts' && mode !== 'type') {
      fail(node, `home index must have no runtime dependencies: ${specifier}`)
    }
    let target = publicEntry(specifier)
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      if (/[\\%?#\x00-\x1f]/.test(specifier)) fail(node, `invalid relative module path ${specifier}`)
      target = relative(sourceRoot, resolve(sourceRoot, posix.dirname(file), specifier)).replaceAll('\\', '/')
      if (owner === 'studio' && target.endsWith('.css') && target.startsWith('../') && !target.startsWith('../../../')) return
    }
    if (!target) {
      if (/^meshoptimizer(?:\/|$)/.test(specifier) && (owner !== 'exporters' || mode === 'static')) {
        fail(node, 'load the mesh encoder on demand in exporters')
      }
      const extensionModel = owner.startsWith('extensions/') && posix.basename(file) === 'model.ts'
      if (!allowsExternal(policy, specifier) || (extensionModel && specifier !== 'zod')) {
        fail(node, `dependency outside ${owner}: ${specifier}`)
      }
      if (owner === 'studio' && mode === 'static' && (specifier === 'three' || specifier.startsWith('three/'))) {
        fail(node, 'load Three.js with import() in Studio')
      }
      return
    }
    const destination = packageOf(target)
    if (!destination || (destination !== owner && policy.packages !== '*' && !policy.packages.includes(destination))) {
      fail(node, `dependency outside ${owner}: ${specifier}`)
    }
    const publicGlb = specifier === '@sceneweave/exporters/glb' && target === glbEntry
    const publicHomeIndex = specifier === '@sceneweave/storage/home-index' && target === homeIndexEntry
    if (destination !== owner && target !== `${destination}/index.js` && !publicGlb && !publicHomeIndex) {
      fail(node, `use the public entry of ${destination}: ${specifier}`)
    }
    if (owner === 'studio' && mode === 'static'
      && (destination === 'render/three' || destination.startsWith('packs/') || destination.startsWith('extensions/'))) {
      fail(node, `load ${destination} with import() in Studio`)
    }
    if (target === glbEntry && mode === 'static' && (owner === 'studio' || owner === 'exporters')) {
      fail(node, `load the GLB implementation with import() in ${owner}`)
    }
    const localCss = destination === owner && (owner === 'studio' || owner.startsWith('extensions/')) && target.endsWith('.css')
    if ((!target.endsWith('.js') && !localCss) || testFile.test(target)) {
      fail(node, `expected a production ESM .js module: ${specifier}`)
    }
  }
  if (syntax.referencedFiles.length || (pure && (syntax.typeReferenceDirectives.length || syntax.libReferenceDirectives.length))) {
    fail(syntax, 'use package imports for dependencies instead of triple-slash references')
  }
  function visit(node) {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateLiteralToken(node))
      && reservedShowcase.test(node.text.replace(/([a-z0-9])([A-Z])/g, '$1-$2')) && !catalogLiteral(file, node)) {
      fail(node, 'showcase-specific logic or copy outside the home catalog')
    }
    if (ts.isImportDeclaration(node)) inspect(node.moduleSpecifier, node.importClause?.isTypeOnly ? 'type' : 'static')
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) inspect(node.moduleSpecifier, node.isTypeOnly ? 'type' : 'static')
    if (ts.isImportTypeNode(node)) {
      if (!ts.isLiteralTypeNode(node.argument)) fail(node, 'import types require literal module paths')
      inspect(node.argument.literal, 'type')
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) fail(node, 'use ESM imports')
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (!node.arguments.length) fail(node, 'missing dynamic import path')
        inspect(node.arguments[0], 'dynamic')
      } else {
        const callee = node.expression.getText(syntax)
        if (callee === 'require' || callee === 'import.meta.glob') fail(node, 'use explicit ESM imports')
        if (pure && platformCalls.has(callee.replace(/^globalThis\./, ''))) fail(node, `platform call in ${owner}: ${callee}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(syntax)
}

export async function productionFiles(dir) {
  return (await readdir(dir, { recursive: true })).map(file => file.replaceAll('\\', '/'))
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !testFile.test(file)).sort()
}

async function checkArchitecture() {
  const files = await productionFiles(sourceRoot)
  const errors = []
  const active = new Set(files.map(packageOf))
  for (const owner of active) {
    if (owner && owner !== 'studio' && !files.includes(`${owner}/index.ts`)) errors.push(`Missing public entry: ${owner}/index.ts`)
  }
  const results = await Promise.allSettled(files.map(async file => checkSource(file, await readFile(resolve(sourceRoot, file), 'utf8'))))
  for (const result of results) if (result.status === 'rejected') errors.push(result.reason.message)
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(`Sceneweave 架构防火墙依赖边界通过（${files.length} 个源码模块）。`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await checkArchitecture()
