// Builds dist/: an ES module, a CommonJS module and type declarations for each. No dependencies are
// bundled because the SDK has none.
import { execFileSync } from 'node:child_process'
import { copyFileSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const dist = join(here, 'dist')
const manifest = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
const source = readFileSync(join(here, 'src/index.ts'), 'utf8')
// The version is written in the source so the SDK needs no file access at run time. Keep the two equal.
if (!source.includes(`export const VERSION = '${manifest.version}'`))
  throw new Error(`src/index.ts VERSION does not match package.json (${manifest.version}).`)

// The core and the optional provider adapters. Each adapter is bundled on its own and imports nothing
// from the core, so `@accreditedagentic/sdk/anthropic` does not load a second copy of it.
const entries = ['index', 'anthropic', 'openai', 'reports', 'tools']

rmSync(dist, { recursive: true, force: true })
const common = { bundle: true, platform: 'neutral', target: 'es2022', logLevel: 'warning' }
for (const entry of entries) {
  const entryPoints = [join(here, `src/${entry}.ts`)]
  await build({ ...common, entryPoints, format: 'esm', outfile: join(dist, `${entry}.js`) })
  await build({ ...common, entryPoints, format: 'cjs', outfile: join(dist, `${entry}.cjs`) })
}

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
execFileSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.build.json')], { stdio: 'inherit' })
// Declarations of modules that are not entry points are not shipped; no entry's declarations refer to one.
for (const file of readdirSync(dist))
  if (file.endsWith('.d.ts') && !entries.includes(file.slice(0, -5))) rmSync(join(dist, file))
for (const entry of entries) {
  if (/from ['"]\.|import\(['"]\./.test(readFileSync(join(dist, `${entry}.d.ts`), 'utf8')))
    throw new Error(`dist/${entry}.d.ts refers to another file; it must stand alone.`)
  // The same declarations serve `require`; TypeScript wants them under the .d.cts name.
  copyFileSync(join(dist, `${entry}.d.ts`), join(dist, `${entry}.d.cts`))
}
globalThis.console.log(
  `built ${manifest.name}@${manifest.version}: ${entries.map((e) => `${e}.js, ${e}.cjs, ${e}.d.ts, ${e}.d.cts`).join(', ')}`,
)
