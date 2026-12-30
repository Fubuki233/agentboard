#!/usr/bin/env bun
/**
 * build-office-viewer.ts - Rebuilds public/office-viewer/ from the pinned
 * cweijan/vscode-office (MIT) commit, injecting Agentboard's bridge.js shim
 * and fixing relative asset paths so the viewer runs under any base path.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const REPO_URL = 'https://github.com/cweijan/vscode-office.git'
const PINNED_COMMIT = '2755c6fb1c17bd35c11295af38a648f4f9917be7'

const projectRoot = path.resolve(import.meta.dir, '..')
const outputDir = path.join(projectRoot, 'public', 'office-viewer')
const bridgePath = path.join(outputDir, 'bridge.js')

async function run(cmd: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) {
    throw new Error(`Command failed (${code}): ${cmd.join(' ')}`)
  }
}

export function patchViewerIndexHtml(html: string): string {
  const withoutBase = html.replace(/<base\s+href="\/"\s*\/?>\s*/i, '')
  if (withoutBase.includes('./bridge.js')) return withoutBase
  return withoutBase.replace(
    /<script\s+type="module"/i,
    '<script src="./bridge.js"></script>\n  <script type="module"'
  )
}

export function patchPdfViewerHtml(html: string): string {
  const withoutBase = html.replace(/<base\s+href="\{\{baseUrl\}\}\/"\s*\/?>\s*/i, '')
  if (withoutBase.includes('../bridge.js')) return withoutBase
  return withoutBase.replace(
    /<script\s+src="\.\.\/lib\/vscode\.js"><\/script>/i,
    '<script src="../bridge.js"></script>\n  <script src="../lib/vscode.js"></script>'
  )
}

export function patchPdfMainJs(source: string): string {
  // Wait for PDFViewerApplication.initializedPromise before emitting "init" so fast
  // same-origin postMessage replies never call PDFViewerApplication.open() before
  // pdfViewer is initialized.
  return source.replace(
    /(\s*PDFViewerApplication\.eventBus\.on\('documentloaded', optsOnLoad\)\r?\n\s*)\}\)\r?\n\s*vscodeEvent\.on\("open", openPdfDocument\)\r?\n\s*vscodeEvent\.emit\("init"\)/,
    '$1  vscodeEvent.on("open", openPdfDocument)\n      vscodeEvent.emit("init")\n    })'
  )
}

async function main() {
  const sourceArg = process.argv[2]
  const tempRoot = sourceArg ? null : await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-vscode-office-'))
  const sourceDir = sourceArg ? path.resolve(sourceArg) : path.join(tempRoot!, 'vscode-office')

  try {
    if (!sourceArg) {
      await run(['git', 'clone', '--depth', '1', REPO_URL, sourceDir], tempRoot!)
      await run(['git', 'fetch', '--depth', '1', 'origin', PINNED_COMMIT], sourceDir)
      await run(['git', 'checkout', PINNED_COMMIT], sourceDir)
    }

    await run(['bun', 'install', '--ignore-scripts'], sourceDir)
    await run(['npx', 'vite', 'build'], sourceDir)

    const builtDir = path.join(sourceDir, 'out', 'webview')
    const bridgeCode = await fs.readFile(bridgePath, 'utf8')

    await fs.rm(outputDir, { recursive: true, force: true })
    await fs.mkdir(outputDir, { recursive: true })
    await fs.cp(builtDir, outputDir, { recursive: true })
    await fs.cp(path.join(sourceDir, 'resource', 'pdf'), path.join(outputDir, 'pdf'), { recursive: true })
    await fs.mkdir(path.join(outputDir, 'lib'), { recursive: true })
    await fs.copyFile(
      path.join(sourceDir, 'resource', 'lib', 'vscode.js'),
      path.join(outputDir, 'lib', 'vscode.js')
    )
    await fs.writeFile(bridgePath, bridgeCode, 'utf8')

    const licensePath = path.join(sourceDir, 'LICENSE')
    if (await fs.stat(licensePath).then(() => true, () => false)) {
      await fs.copyFile(licensePath, path.join(outputDir, 'LICENSE'))
    }

    const indexPath = path.join(outputDir, 'index.html')
    const rawHtml = await fs.readFile(indexPath, 'utf8')
    await fs.writeFile(indexPath, patchViewerIndexHtml(rawHtml), 'utf8')

    const pdfHtmlPath = path.join(outputDir, 'pdf', 'viewer.html')
    const rawPdfHtml = await fs.readFile(pdfHtmlPath, 'utf8')
    await fs.writeFile(pdfHtmlPath, patchPdfViewerHtml(rawPdfHtml), 'utf8')

    const pdfMainPath = path.join(outputDir, 'pdf', 'main.js')
    const rawPdfMain = await fs.readFile(pdfMainPath, 'utf8')
    await fs.writeFile(pdfMainPath, patchPdfMainJs(rawPdfMain), 'utf8')

    console.log(`Built public/office-viewer from ${PINNED_COMMIT}`)
  } finally {
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  }
}

if (import.meta.main) {
  await main()
}
