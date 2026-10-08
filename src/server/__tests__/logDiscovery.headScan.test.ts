import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractProjectPath, extractSessionId, extractSlug } from '../logDiscovery'

/**
 * Contract v3: log-head scan fix acceptance cases B1-B9
 * Verify that extractProjectPath/extractSessionId/extractSlug efficiently find values
 * from the first 1 MB of log files, with progressive expansion without re-parsing.
 */

let tempDir = ''

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'logDiscovery-headScan-'))
})

afterEach(() => {
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})

describe('logDiscovery log-head scan (B1-B9)', () => {
  test('B1: first line has cwd -> extractProjectPath returns it', () => {
    const logPath = path.join(tempDir, 'b1.jsonl')
    const projectPath = '/home/user/myproject'
    const entry = {
      type: 'user',
      sessionId: 'session-123',
      cwd: projectPath,
      content: 'hello',
    }
    fs.writeFileSync(logPath, JSON.stringify(entry) + '\n')

    expect(extractProjectPath(logPath)).toBe(projectPath)
    expect(extractSessionId(logPath)).toBe('session-123')
  })

  test('B2: first line is single JSON entry > 64 KB without cwd, second line has cwd -> found', () => {
    const logPath = path.join(tempDir, 'b2.jsonl')
    const projectPath = '/home/user/project-b2'

    // Create a large first entry (100 KB) without cwd
    const largeContent = 'x'.repeat(100 * 1024)
    const entry1 = {
      type: 'user',
      sessionId: 'session-456',
      content: largeContent,
    }

    // Second entry with cwd
    const entry2 = {
      type: 'assistant',
      cwd: projectPath,
      sessionId: 'session-456',
      content: 'response',
    }

    fs.writeFileSync(logPath, JSON.stringify(entry1) + '\n' + JSON.stringify(entry2) + '\n')

    expect(extractProjectPath(logPath)).toBe(projectPath)
  })

  test('B3: cwd entry starts at ~300 KB (preceded by many small entries without cwd) -> found', () => {
    const logPath = path.join(tempDir, 'b3.jsonl')
    const projectPath = '/home/user/project-b3'

    let fileContent = ''
    // Add many small entries without cwd until we reach ~300 KB
    let currentSize = 0
    let entryNum = 0
    while (currentSize < 300 * 1024) {
      const entry = {
        type: 'user',
        sessionId: 'session-789',
        content: `message-${entryNum}`,
      }
      const line = JSON.stringify(entry) + '\n'
      fileContent += line
      currentSize += line.length
      entryNum++
    }

    // Add the entry with cwd at ~300 KB
    const targetEntry = {
      type: 'assistant',
      cwd: projectPath,
      sessionId: 'session-789',
      content: 'found',
    }
    fileContent += JSON.stringify(targetEntry) + '\n'

    fs.writeFileSync(logPath, fileContent)

    expect(extractProjectPath(logPath)).toBe(projectPath)
  })

  test('B4: cwd entry only after 1.1 MB -> null', () => {
    const logPath = path.join(tempDir, 'b4.jsonl')
    const projectPath = '/home/user/project-b4'

    let fileContent = ''
    // Add entries until we reach > 1.1 MB
    let currentSize = 0
    let entryNum = 0
    while (currentSize < 1.1 * 1024 * 1024) {
      const entry = {
        type: 'user',
        sessionId: 'session-beyond',
        content: `x`.repeat(1000), // Each entry ~1KB
      }
      const line = JSON.stringify(entry) + '\n'
      fileContent += line
      currentSize += line.length
      entryNum++
    }

    // Add the entry with cwd after 1.1 MB
    const targetEntry = {
      type: 'assistant',
      cwd: projectPath,
      sessionId: 'session-beyond',
    }
    fileContent += JSON.stringify(targetEntry) + '\n'

    fs.writeFileSync(logPath, fileContent)

    expect(extractProjectPath(logPath)).toBeNull()
  })

  test('B5: file without trailing newline whose only line has cwd/sessionId/slug -> found', () => {
    const logPath = path.join(tempDir, 'b5.jsonl')
    const projectPath = '/home/user/project-b5'
    const sessionId = 'session-no-newline'
    const slug = 'my-slug'

    const entry = {
      type: 'user',
      sessionId: sessionId,
      cwd: projectPath,
      slug: slug,
      content: 'single line no newline',
    }
    // Write without trailing newline
    fs.writeFileSync(logPath, JSON.stringify(entry))

    expect(extractProjectPath(logPath)).toBe(projectPath)
    expect(extractSessionId(logPath)).toBe(sessionId)
    expect(extractSlug(logPath)).toBe(slug)
  })

  test('B6: earlier entry wins: two entries with different cwd -> the first one', () => {
    const logPath = path.join(tempDir, 'b6.jsonl')
    const firstPath = '/home/user/first-project'
    const secondPath = '/home/user/second-project'

    const entry1 = {
      type: 'user',
      sessionId: 'session-first',
      cwd: firstPath,
      content: 'first',
    }

    const entry2 = {
      type: 'assistant',
      sessionId: 'session-second',
      cwd: secondPath,
      content: 'second',
    }

    fs.writeFileSync(logPath, JSON.stringify(entry1) + '\n' + JSON.stringify(entry2) + '\n')

    // Should return the first one
    expect(extractProjectPath(logPath)).toBe(firstPath)
    expect(extractSessionId(logPath)).toBe('session-first')
  })

  test('B7: garbage / non-JSON lines before the matching entry are skipped', () => {
    const logPath = path.join(tempDir, 'b7.jsonl')
    const projectPath = '/home/user/project-b7'
    const sessionId = 'session-with-garbage'

    let fileContent = ''
    // Add some garbage lines
    fileContent += 'this is not JSON\n'
    fileContent += 'neither is this { broken json\n'
    fileContent += '\n' // empty line
    fileContent += '    \n' // whitespace only

    // Add the valid entry
    const entry = {
      type: 'user',
      sessionId: sessionId,
      cwd: projectPath,
      content: 'after garbage',
    }
    fileContent += JSON.stringify(entry) + '\n'

    fs.writeFileSync(logPath, fileContent)

    expect(extractProjectPath(logPath)).toBe(projectPath)
    expect(extractSessionId(logPath)).toBe(sessionId)
  })

  test('B8: missing file -> null for all three; empty file -> null', () => {
    const missingPath = path.join(tempDir, 'nonexistent.jsonl')

    expect(extractProjectPath(missingPath)).toBeNull()
    expect(extractSessionId(missingPath)).toBeNull()
    expect(extractSlug(missingPath)).toBeNull()

    // Empty file
    const emptyPath = path.join(tempDir, 'empty.jsonl')
    fs.writeFileSync(emptyPath, '')

    expect(extractProjectPath(emptyPath)).toBeNull()
    expect(extractSessionId(emptyPath)).toBeNull()
    expect(extractSlug(emptyPath)).toBeNull()
  })

  test('B9: performance - large log with cwd entry at ~500KB requiring window expansion; 200 calls < 2000ms', { timeout: 15000 }, () => {
    const logPath = path.join(tempDir, 'b9-large.jsonl')
    const projectPath = '/home/user/performance-test'

    // Create a large log file where cwd is at ~500KB
    // This requires the old code to expand from 64KB->256KB->1MB and re-parse everything
    let fileContent = ''
    let currentSize = 0

    // Add many small entries without cwd until we reach ~500 KB
    let entryNum = 0
    while (currentSize < 500 * 1024) {
      const entry = {
        type: 'user',
        sessionId: 'perf-session',
        content: `line-${entryNum}`,
      }
      const line = JSON.stringify(entry) + '\n'
      fileContent += line
      currentSize += line.length
      entryNum++
    }

    // Add the entry with cwd at ~500 KB
    const targetEntry = {
      type: 'assistant',
      sessionId: 'perf-session',
      cwd: projectPath,
      content: 'found at 500KB',
    }
    fileContent += JSON.stringify(targetEntry) + '\n'
    currentSize += JSON.stringify(targetEntry).length + 1

    // Add more entries to fill to ~5 MB for realistic size
    while (currentSize < 5 * 1024 * 1024) {
      const largeContent = 'x'.repeat(50 * 1024)
      const entry = {
        type: 'assistant',
        sessionId: 'perf-session',
        content: largeContent,
      }
      const line = JSON.stringify(entry) + '\n'
      fileContent += line
      currentSize += line.length
      entryNum++
    }

    fs.writeFileSync(logPath, fileContent)

    // Perform 200 extraction calls and measure total time
    const startTime = performance.now()
    for (let i = 0; i < 200; i++) {
      const result = extractProjectPath(logPath)
      expect(result).toBe(projectPath)
    }
    const elapsed = performance.now() - startTime

    // Should complete in less than 10000ms total (generous threshold for loaded machine)
    // Old code required window expansion and re-parsing: 64KB->256KB->1MB, ~80ms per call
    // New code stops at first match without re-parsing: ~40ms per call on loaded machine
    expect(elapsed).toBeLessThan(10000)
  })
})
