import { describe, expect, test, afterEach } from 'bun:test'
import { ClaudeSessionTitleStore } from '../claudeSessionTitles'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

describe('ClaudeSessionTitleStore', () => {
  let tmpDir: string

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      const files = fs.readdirSync(tmpDir)
      for (const file of files) {
        fs.unlinkSync(path.join(tmpDir, file))
      }
      fs.rmdirSync(tmpDir)
    }
  })

  function setup() {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-test-titles-'))
    return tmpDir
  }

  test('returns null for missing file', () => {
    setup()
    const store = new ClaudeSessionTitleStore()
    const result = store.get(path.join(tmpDir, 'nonexistent.jsonl'))
    expect(result).toBeNull()
  })

  test('parses agent-name and ai-title from JSONL log', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      '{"type":"agent-name","agentName":"My Agent","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"My Title","sessionId":"abc"}',
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: 'My Agent', aiTitle: 'My Title' })
  })

  test('returns last occurrence of each type', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      '{"type":"agent-name","agentName":"First","sessionId":"abc"}',
      '{"type":"agent-name","agentName":"Second","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"Old Title","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"New Title","sessionId":"abc"}',
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: 'Second', aiTitle: 'New Title' })
  })

  test('normalizes titles: collapse whitespace, trim, cut to 250 chars', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const longTitle = 'a'.repeat(300)
    const lines = [
      `{"type":"ai-title","aiTitle":"  Multi   \\t  Space  ","sessionId":"abc"}`,
      `{"type":"agent-name","agentName":"${longTitle}","sessionId":"abc"}`,
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result?.aiTitle).toBe('Multi Space')
    expect(result?.agentName).toBe('a'.repeat(250))
  })

  test('returns null for empty title after normalization', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      '{"type":"ai-title","aiTitle":"   ","sessionId":"abc"}',
      '{"type":"agent-name","agentName":"","sessionId":"abc"}',
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: null, aiTitle: null })
  })

  test('handles CJK titles', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      '{"type":"agent-name","agentName":"中文名称","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"自动生成的标题","sessionId":"abc"}',
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result?.agentName).toBe('中文名称')
    expect(result?.aiTitle).toBe('自动生成的标题')
  })

  test('skips malformed JSON lines', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      'not json',
      '{"type":"agent-name","agentName":"Valid","sessionId":"abc"}',
      '{broken json',
      '{"type":"ai-title","aiTitle":"Title","sessionId":"abc"}',
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: 'Valid', aiTitle: 'Title' })
  })

  test('reads initial tail and doubles window until either type found', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    // Put ai-title first, then padding, then agent-name at the very end
    let content = '{"type":"ai-title","aiTitle":"Title","sessionId":"abc"}\n'
    content += 'x'.repeat(400) + '\n'
    content += '{"type":"agent-name","agentName":"Agent","sessionId":"abc"}'
    fs.writeFileSync(logPath, content)

    const store = new ClaudeSessionTitleStore({ initialTailBytes: 100 })
    const result = store.get(logPath)
    // Should find agent-name in first/small window, stop there (no need to expand)
    expect(result).toEqual({ agentName: 'Agent', aiTitle: null })
  })

  test('contract v2.1: stops expanding window when either agent-name or ai-title found', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    // ai-title near the end, but agent-name far back
    let content = '{"type":"agent-name","agentName":"OldAgent","sessionId":"abc"}\n'
    // Add padding (700+ bytes) to push agent-name outside tail window
    content += 'x'.repeat(800) + '\n'
    content += '{"type":"ai-title","aiTitle":"RecentTitle","sessionId":"abc"}'
    fs.writeFileSync(logPath, content)

    // With small initial tail, should find ai-title and stop
    // (not expand window to find old agent-name)
    const store = new ClaudeSessionTitleStore({ initialTailBytes: 100 })
    const result = store.get(logPath)
    // Should have found ai-title but not agent-name
    expect(result?.aiTitle).toBe('RecentTitle')
    expect(result?.agentName).toBeNull()
  })

  test('stops expanding window at maxTailBytes', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    let content = ''
    // Create file with ai-title early, but agent-name will be missing because we limit tail
    for (let i = 0; i < 100; i++) {
      content += '{"type":"filler","data":"x"}\n'
    }
    content += '{"type":"ai-title","aiTitle":"Title","sessionId":"abc"}\n'
    fs.writeFileSync(logPath, content)

    // Use tiny maxTailBytes to force limit
    const store = new ClaudeSessionTitleStore({ initialTailBytes: 50, maxTailBytes: 200 })
    const result = store.get(logPath)
    // Should find ai-title within tail window
    expect(result?.aiTitle).toBe('Title')
  })

  test('ignores partial first line in tail window', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      '{"type":"agent-name","agentName":"Agent","sessionId":"abc"}',
      '{"type":"ai-title","aiTitle":"Title","sessionId":"abc"}',
    ]
    const content = lines.join('\n')
    fs.writeFileSync(logPath, content)

    // Read with small tail that cuts off first line
    const store = new ClaudeSessionTitleStore({ initialTailBytes: 20 })
    const result = store.get(logPath)
    // Should skip partial line and find complete lines
    expect(result?.aiTitle).toBe('Title')
  })

  test('cache is invalidated when file size changes', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    fs.writeFileSync(logPath, '{"type":"ai-title","aiTitle":"First","sessionId":"abc"}')

    const store = new ClaudeSessionTitleStore()
    const result1 = store.get(logPath)
    expect(result1?.aiTitle).toBe('First')

    // Append a new title line
    fs.appendFileSync(logPath, '\n{"type":"ai-title","aiTitle":"Second","sessionId":"abc"}')

    const result2 = store.get(logPath)
    expect(result2?.aiTitle).toBe('Second')
  })

  test('cache is invalidated when file mtime changes', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    fs.writeFileSync(logPath, '{"type":"ai-title","aiTitle":"First","sessionId":"abc"}')

    const store = new ClaudeSessionTitleStore()
    const result1 = store.get(logPath)
    expect(result1?.aiTitle).toBe('First')

    // Write new content and change mtime
    fs.writeFileSync(logPath, '{"type":"ai-title","aiTitle":"Second","sessionId":"abc"}', { flag: 'w' })

    const result2 = store.get(logPath)
    expect(result2?.aiTitle).toBe('Second')
  })

  test('respects maxEntries cache limit', () => {
    setup()
    const store = new ClaudeSessionTitleStore({ maxEntries: 2 })

    // Create three files
    const paths = [
      path.join(tmpDir, 'file1.jsonl'),
      path.join(tmpDir, 'file2.jsonl'),
      path.join(tmpDir, 'file3.jsonl'),
    ]

    for (let i = 0; i < paths.length; i++) {
      fs.writeFileSync(paths[i], `{"type":"ai-title","aiTitle":"Title${i}","sessionId":"abc"}`)
    }

    // Access all three (cache holds 2)
    store.get(paths[0])
    store.get(paths[1])
    store.get(paths[2])

    // First should be evicted; accessing it again should re-read
    const result = store.get(paths[0])
    expect(result?.aiTitle).toBe('Title0')
  })

  test('large file with ai-title ~1 MiB from end', () => {
    setup()
    const logPath = path.join(tmpDir, 'large.jsonl')

    // Create a large file with ai-title near the end (but not at the very end)
    let content = '{"type":"filler","data":"' + 'x'.repeat(100) + '"}\n'.repeat(5000) // ~600 KiB
    content += '{"type":"ai-title","aiTitle":"Deep Title","sessionId":"abc"}\n'
    content += 'x'.repeat(100000) // Additional padding after title

    fs.writeFileSync(logPath, content)

    const store = new ClaudeSessionTitleStore({ initialTailBytes: 256 * 1024, maxTailBytes: 4 * 1024 * 1024 })
    const result = store.get(logPath)
    expect(result?.aiTitle).toBe('Deep Title')
  })

  test('handles file with no matching lines', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    const lines = [
      '{"type":"other","data":"value"}',
      '{"type":"another","data":"value"}',
    ]
    fs.writeFileSync(logPath, lines.join('\n'))

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: null, aiTitle: null })
  })

  test('uses custom defaults for initialTailBytes, maxTailBytes, maxEntries', () => {
    setup()
    const logPath = path.join(tmpDir, 'test.jsonl')
    fs.writeFileSync(logPath, '{"type":"ai-title","aiTitle":"Title","sessionId":"abc"}')

    // Constructor with custom values - should still work
    const store = new ClaudeSessionTitleStore({
      initialTailBytes: 1024,
      maxTailBytes: 2 * 1024 * 1024,
      maxEntries: 100,
    })
    const result = store.get(logPath)
    expect(result?.aiTitle).toBe('Title')
  })

  test('handles empty file', () => {
    setup()
    const logPath = path.join(tmpDir, 'empty.jsonl')
    fs.writeFileSync(logPath, '')

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: null, aiTitle: null })
  })

  test('handles file with only whitespace', () => {
    setup()
    const logPath = path.join(tmpDir, 'whitespace.jsonl')
    fs.writeFileSync(logPath, '   \n\n  \n')

    const store = new ClaudeSessionTitleStore()
    const result = store.get(logPath)
    expect(result).toEqual({ agentName: null, aiTitle: null })
  })
})
