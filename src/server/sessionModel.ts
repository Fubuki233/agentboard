/**
 * sessionModel.ts — Reads the active model from trusted agent JSONL metadata.
 */

import fs from 'node:fs'
import type { AgentType } from '../shared/types'

const REVERSE_SCAN_CHUNK_BYTES = 512 * 1024
const APPEND_OVERLAP_BYTES = 512 * 1024
const MAX_MODEL_LENGTH = 160
const MAX_CACHE_ENTRIES = 512

type JsonRecord = Record<string, unknown>

interface ModelCacheEntry {
  mtimeMs: number
  size: number
  model: string | null
}

const modelCache = new Map<string, ModelCacheEntry>()

function asRecord(value: unknown): JsonRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as JsonRecord
}

function cleanModel(value: unknown): string | null {
  if (typeof value === 'string') {
    const model = Array.from(value)
      .filter((character) => {
        const code = character.charCodeAt(0)
        return code >= 32 && code !== 127
      })
      .join('')
      .trim()
    return model ? model.slice(0, MAX_MODEL_LENGTH) : null
  }

  const record = asRecord(value)
  if (!record) return null
  return cleanModel(record.id ?? record.modelId ?? record.model_id ?? record.name)
}

function modelFromEntry(entry: JsonRecord, agentType?: AgentType): string | null {
  const type = typeof entry.type === 'string' ? entry.type : ''
  const payload = asRecord(entry.payload)

  // Codex writes the selected model on every turn and whenever settings apply.
  if (type === 'turn_context') {
    return cleanModel(payload?.model)
  }
  if (type === 'event_msg' && payload?.type === 'thread_settings_applied') {
    const settings = asRecord(payload.thread_settings)
    return cleanModel(settings?.model)
  }
  if (type === 'session_meta' && (agentType === 'codex' || !agentType)) {
    return cleanModel(payload?.model ?? entry.model)
  }

  // Claude assistant records carry the concrete model that produced the turn.
  if (type === 'assistant') {
    const message = asRecord(entry.message)
    return cleanModel(message?.model ?? entry.model)
  }
  if (type === 'system') {
    return cleanModel(entry.model ?? payload?.model)
  }

  // Pi and other JSONL agents emit an explicit model-change record.
  if (type === 'model_change' || type === 'model_changed') {
    return cleanModel(
      entry.model ??
      entry.modelId ??
      entry.model_id ??
      payload?.model ??
      payload?.modelId ??
      payload?.model_id
    )
  }

  return null
}

function modelFromText(text: string, agentType?: AgentType, skipFirst = false): string | null {
  const lines = text.split(/\r?\n/)
  if (skipFirst) lines.shift()

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim()
    if (!line) continue
    try {
      const entry = asRecord(JSON.parse(line))
      if (!entry) continue
      const model = modelFromEntry(entry, agentType)
      if (model) return model
    } catch {
      // The active log can end with a partially written JSON object.
    }
  }
  return null
}

function readRange(filePath: string, start: number, length: number): string {
  const fd = fs.openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const bytesRead = fs.readSync(fd, buffer, 0, length, start)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function modelFromLine(lineBuffer: Buffer, agentType?: AgentType): string | null {
  const line = lineBuffer.toString('utf8').trim()
  if (!line) return null
  try {
    const entry = asRecord(JSON.parse(line))
    return entry ? modelFromEntry(entry, agentType) : null
  } catch {
    return null
  }
}

/**
 * Scan complete JSONL records from newest to oldest. This deliberately works
 * with byte buffers until a full line is assembled: Codex tool events can be
 * several megabytes, so a fixed tail read can begin inside one giant record
 * and miss the preceding turn_context that contains the model.
 */
function scanModelBackward(
  filePath: string,
  size: number,
  agentType?: AgentType
): string | null {
  const fd = fs.openSync(filePath, 'r')
  let end = size
  let newerLineFragment = Buffer.alloc(0)

  try {
    while (end > 0) {
      const start = Math.max(0, end - REVERSE_SCAN_CHUNK_BYTES)
      const length = end - start
      const chunk = Buffer.alloc(length)
      const bytesRead = fs.readSync(fd, chunk, 0, length, start)
      const combined = Buffer.concat([
        chunk.subarray(0, bytesRead),
        newerLineFragment,
      ])

      let lineEnd = combined.length
      for (let index = combined.length - 1; index >= 0; index -= 1) {
        if (combined[index] !== 10) continue
        const model = modelFromLine(combined.subarray(index + 1, lineEnd), agentType)
        if (model) return model
        lineEnd = index
      }

      newerLineFragment = Buffer.from(combined.subarray(0, lineEnd))
      end = start
    }

    return modelFromLine(newerLineFragment, agentType)
  } finally {
    fs.closeSync(fd)
  }
}

function remember(filePath: string, entry: ModelCacheEntry): void {
  if (!modelCache.has(filePath) && modelCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = modelCache.keys().next().value
    if (typeof oldestKey === 'string') modelCache.delete(oldestKey)
  }
  modelCache.delete(filePath)
  modelCache.set(filePath, entry)
}

export function extractSessionModel(
  filePath: string | undefined,
  agentType?: AgentType
): string | null {
  if (!filePath || agentType === 'agy' || agentType === 'dsh' || filePath.endsWith('.db')) return null

  try {
    const stat = fs.statSync(filePath)
    const cached = modelCache.get(filePath)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.model
    }

    let model: string | null
    if (cached && stat.size > cached.size) {
      const appendStart = Math.max(0, cached.size - APPEND_OVERLAP_BYTES)
      const appendedModel = modelFromText(
        readRange(filePath, appendStart, stat.size - appendStart),
        agentType,
        appendStart > 0
      )
      model = appendedModel ?? cached.model
    } else {
      model = scanModelBackward(filePath, stat.size, agentType)
    }

    remember(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, model })
    return model
  } catch {
    return null
  }
}

export function clearSessionModelCache(): void {
  modelCache.clear()
}
