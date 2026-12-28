// A full-screen backdrop blur is redrawn on every frame while anything under it moves
// (a running chat always does), which dropped open images and dialogs to about 7 fps.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const clientDir = join(import.meta.dir, '..')

test('full-screen overlays do not blur the page behind them', () => {
  const offenders: string[] = []
  for (const file of new Bun.Glob('**/*.tsx').scanSync(clientDir)) {
    if (file.startsWith('__tests__')) continue
    const classLists = readFileSync(join(clientDir, file), 'utf8').match(/(["'`])(?:(?!\1)[^\n])*\bfixed inset-0\b(?:(?!\1)[^\n])*\1/g) ?? []
    if (classLists.some((classes) => classes.includes('backdrop-blur'))) offenders.push(file)
  }
  expect(offenders).toEqual([])
})
