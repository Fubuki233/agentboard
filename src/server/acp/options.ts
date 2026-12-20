/**
 * Pure parsers for ACP session options (`configOptions`, legacy `models`, `modes`,
 * and `availableCommands`).
 */
import type {
  AcpConfigOption,
  AcpModesState,
  AcpOptionChoice,
  AcpOptionGroup,
  AcpSlashCommand,
} from '../../shared/acp'

function toChoice(entry: Record<string, unknown>): AcpOptionChoice {
  const value = String(entry.value ?? '')
  return {
    value,
    name: String(entry.name || value),
    description: entry.description ? String(entry.description) : undefined,
  }
}

export function flattenOptionChoices(
  options: Array<AcpOptionChoice | AcpOptionGroup>
): AcpOptionChoice[] {
  const out: AcpOptionChoice[] = []
  for (const item of options) {
    if ('options' in item && Array.isArray(item.options)) {
      out.push(...item.options)
    } else {
      out.push(item as AcpOptionChoice)
    }
  }
  return out
}

export function parseConfigOptions(raw: unknown): AcpConfigOption[] | null {
  if (!Array.isArray(raw)) return null
  const out: AcpConfigOption[] = []

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (!rec.id) continue

    const id = String(rec.id)
    const name = String(rec.name || id)
    const description = rec.description ? String(rec.description) : undefined
    const category = rec.category ? String(rec.category) : undefined

    if (rec.type === 'boolean') {
      out.push({
        id,
        name,
        description,
        category,
        type: 'boolean',
        currentValue: Boolean(rec.currentValue),
      })
      continue
    }

    const groups: Array<AcpOptionChoice | AcpOptionGroup> = []
    if (Array.isArray(rec.options)) {
      for (const entry of rec.options) {
        if (!entry || typeof entry !== 'object') continue
        const entryRec = entry as Record<string, unknown>
        if (Array.isArray(entryRec.options)) {
          groups.push({
            group: String(entryRec.group || entryRec.name || ''),
            name: String(entryRec.name || entryRec.group || ''),
            options: entryRec.options
              .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
              .map(toChoice),
          })
        } else {
          groups.push(toChoice(entryRec))
        }
      }
    }

    out.push({
      id,
      name,
      description,
      category,
      type: 'select',
      currentValue: String(rec.currentValue ?? ''),
      options: groups,
    })
  }

  return out
}

export function parseModes(raw: unknown): AcpModesState | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  if (!Array.isArray(rec.availableModes)) return null

  const available = rec.availableModes
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && (m as Record<string, unknown>).id))
    .map((m) => ({
      id: String(m.id),
      name: String(m.name || m.id),
      description: m.description ? String(m.description) : undefined,
    }))

  return {
    current: String(rec.currentModeId ?? available[0]?.id ?? ''),
    available,
  }
}

export function parseSessionOptionsFromResult(result: Record<string, unknown>): {
  configOptions: AcpConfigOption[]
  legacyModel: boolean
  modes: AcpModesState | null
} {
  let configOptions = parseConfigOptions(result.configOptions)
  let legacyModel = false

  if (configOptions === null) {
    configOptions = []
    const models = result.models
    if (models && typeof models === 'object') {
      const mRec = models as Record<string, unknown>
      if (Array.isArray(mRec.availableModels)) {
        const choices: AcpOptionChoice[] = mRec.availableModels
          .filter(
            (m): m is Record<string, unknown> =>
              Boolean(m && typeof m === 'object' && (m as Record<string, unknown>).modelId)
          )
          .map((m) => ({
            value: String(m.modelId),
            name: String(m.name || m.modelId),
            description: m.description ? String(m.description) : undefined,
          }))
        if (choices.length > 0) {
          legacyModel = true
          configOptions = [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: String(mRec.currentModelId ?? choices[0]?.value ?? ''),
              options: choices,
            },
          ]
        }
      }
    }
  }

  const modes = deriveModes(configOptions, parseModes(result.modes))
  return { configOptions, legacyModel, modes }
}

export function deriveModes(
  configOptions: AcpConfigOption[],
  fallbackModes: AcpModesState | null
): AcpModesState | null {
  const modeOption = configOptions.find(
    (opt): opt is Extract<AcpConfigOption, { type: 'select' }> =>
      opt.type === 'select' && (opt.category === 'mode' || opt.id === 'mode')
  )
  if (modeOption) {
    return {
      current: modeOption.currentValue,
      optionId: modeOption.id,
      available: flattenOptionChoices(modeOption.options).map((c) => ({
        id: c.value,
        name: c.name,
        description: c.description,
      })),
    }
  }
  return fallbackModes
}

export function parseSlashCommands(raw: unknown): AcpSlashCommand[] {
  if (!Array.isArray(raw)) return []
  const out: AcpSlashCommand[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (!rec.name) continue
    const input = rec.input && typeof rec.input === 'object' ? (rec.input as Record<string, unknown>) : null
    out.push({
      name: String(rec.name),
      description: rec.description ? String(rec.description) : undefined,
      hint: input?.hint ? String(input.hint) : undefined,
    })
  }
  return out
}
