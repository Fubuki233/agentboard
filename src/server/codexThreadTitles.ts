import fs from 'node:fs'
import path from 'node:path'
import { Database } from 'bun:sqlite'

export interface CodexThreadTitle {
  name: string | null
  title: string | null
}

/**
 * Read the title index maintained by Codex CLI itself. The connection is
 * read-only: AgentBoard should consume Codex metadata, never mutate it.
 */
export class CodexThreadTitleStore {
  private readonly databasePath: string | null
  private database: Database | null = null

  constructor(codexHomeDir: string | undefined) {
    this.databasePath = codexHomeDir
      ? path.join(codexHomeDir, 'state_5.sqlite')
      : null
  }

  get(sessionId: string): CodexThreadTitle | null {
    if (!sessionId.trim()) return null

    try {
      const database = this.getDatabase()
      if (!database) return null
      const row = database
        .query('SELECT name, title FROM threads WHERE id = ? LIMIT 1')
        .get(sessionId) as CodexThreadTitle | null
      return row ?? null
    } catch {
      // Codex can replace/migrate its state database while AgentBoard is
      // running. Drop the stale handle and retry naturally on the next refresh.
      this.close()
      return null
    }
  }

  close(): void {
    this.database?.close()
    this.database = null
  }

  private getDatabase(): Database | null {
    if (this.database) return this.database
    if (!this.databasePath || !fs.existsSync(this.databasePath)) return null

    this.database = new Database(this.databasePath, {
      readonly: true,
      create: false,
    })
    return this.database
  }
}
