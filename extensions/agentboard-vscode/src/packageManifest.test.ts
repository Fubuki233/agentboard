import { describe, expect, test } from 'bun:test'
import path from 'node:path'

describe('extension manifest', () => {
  test('makes integrated-terminal right click paste instead of opening New Terminal', async () => {
    const manifest = await Bun.file(
      path.resolve(__dirname, '..', 'package.json'),
    ).json() as {
      contributes?: {
        configurationDefaults?: Record<string, unknown>
        commands?: Array<{ command?: string }>
        menus?: { 'view/title'?: Array<{ command?: string }> }
        configuration?: { properties?: Record<string, unknown> }
      }
    }

    expect(
      manifest.contributes?.configurationDefaults?.[
        'terminal.integrated.rightClickBehavior'
      ],
    ).toBe('paste')
    expect(
      manifest.contributes?.configurationDefaults?.[
        'terminal.integrated.copyOnSelection'
      ],
    ).toBe(true)
    expect(
      manifest.contributes?.configurationDefaults?.[
        'terminal.integrated.altClickMovesCursor'
      ],
    ).toBe(false)
    expect(
      manifest.contributes?.configurationDefaults?.[
        'terminal.integrated.scrollback'
      ],
    ).toBe(100000)
    expect(manifest.contributes?.commands).toContainEqual(
      expect.objectContaining({ command: 'agentboard.createSession' }),
    )
    expect(manifest.contributes?.menus?.['view/title']).toContainEqual(
      expect.objectContaining({ command: 'agentboard.createSession' }),
    )
    expect(
      manifest.contributes?.configuration?.properties?.['agentboard.defaultCommand'],
    ).toBeDefined()
  })
})
