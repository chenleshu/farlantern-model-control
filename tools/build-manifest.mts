import { readFile, writeFile } from 'node:fs/promises'
import { product } from '../src/product.ts'

const target = new URL('../orca-plugin.json', import.meta.url)
const manifest = {
  manifestVersion: 2,
  id: product.repository,
  publisher: product.publisher,
  name: product.name,
  version: product.version,
  description: 'Monitor AI model engines across machines, view account usage, and set up signed control on supported hosts.',
  license: 'MIT',
  cover: { path: 'assets/screenshots/overview.png', alt: 'FarLantern host overview with synthetic data' },
  screenshots: [
    { path: 'assets/screenshots/overview.png', alt: 'Local engine overview with synthetic data', theme: 'light' },
    { path: 'assets/screenshots/detail.png', alt: 'Single host and model readings with synthetic data', theme: 'light' },
    { path: 'assets/screenshots/cloud.png', alt: 'Account measured tokens and estimated costs with synthetic data', theme: 'light' },
    { path: 'assets/screenshots/combined.png', alt: 'Combined engine and cloud usage view with synthetic data', theme: 'dark' },
  ],
  engines: { orca: '>=1.4.322' },
  execution: 'trusted-worker',
  pluginApi: 1,
  main: 'src/worker.ts',
  capabilities: [{ kind: 'storage:own' }, { kind: 'secrets:own' }],
  contributes: {
    panels: [{ id: 'engine-monitor', title: product.shortName, icon: 'gauge', entry: 'src/panel.tsx', ui: 'components' }],
  },
}
const expected = JSON.stringify(manifest, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (await readFile(target, 'utf8') !== expected) throw new Error('Generated manifest is outdated')
} else {
  await writeFile(target, expected)
}
