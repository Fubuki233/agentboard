/**
 * Claude's option questions (AskUserQuestion) as the Claude ACP adapter sends them:
 * a form elicitation with one choice field per question, plus an optional
 * `<field>_custom` text field for the user's own answer.
 */
import type { ChatQuestion, ChatQuestionAnswers, ChatQuestionOption } from '../../shared/acp'

const CUSTOM_SUFFIX = '_custom'

type JsonObject = Record<string, unknown>

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function readOptions(value: unknown): ChatQuestionOption[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const options: ChatQuestionOption[] = []
  for (const item of value) {
    const option = asObject(item)
    if (!option || typeof option.const !== 'string') return null
    const description = asText(option.description)
    options.push({
      value: option.const,
      label: asText(option.title) || option.const,
      ...(description ? { description } : {}),
    })
  }
  return options
}

/** The questions of an `elicitation/create` request, or null for a form the chat cannot draw. */
export function parseQuestionForm(params: JsonObject): ChatQuestion[] | null {
  const schema = asObject(params.requestedSchema)
  const fields = asObject(schema?.properties)
  if (params.mode !== 'form' || !schema || !fields) return null
  if (Array.isArray(schema.required) && schema.required.length > 0) return null

  const questions: ChatQuestion[] = []
  const customKeys: string[] = []
  for (const [key, value] of Object.entries(fields)) {
    const field = asObject(value)
    if (!field) return null
    const isCustom = key.endsWith(CUSTOM_SUFFIX) && key.slice(0, -CUSTOM_SUFFIX.length) in fields
    if (isCustom && field.type === 'string') {
      customKeys.push(key)
      continue
    }
    const multiple = field.type === 'array'
    if (multiple && (field.minItems !== undefined || field.maxItems !== undefined)) return null
    const options = readOptions(multiple ? asObject(field.items)?.anyOf : field.oneOf)
    if (!options) return null
    questions.push({ key, text: asText(field.description), multiple, options })
  }

  // The adapter puts the text of a lone question into `message`.
  if (questions.length === 1) questions[0]!.text = asText(params.message) || questions[0]!.text
  if (questions.length === 0 || questions.some((question) => !question.text)) return null
  for (const customKey of customKeys) {
    const question = questions.find((q) => `${q.key}${CUSTOM_SUFFIX}` === customKey)
    if (!question) return null
    question.customKey = customKey
  }
  return questions
}

/** The form content for the user's answers, or null when they do not fit the questions. */
export function questionFormContent(
  questions: ChatQuestion[],
  answers: ChatQuestionAnswers
): Record<string, string | string[]> | null {
  if (Object.keys(answers).some((key) => !questions.some((q) => q.key === key))) return null

  const content: Record<string, string | string[]> = {}
  for (const question of questions) {
    const answer = answers[question.key]
    if (!answer) continue
    const picked = question.options.map((o) => o.value).filter((v) => answer.selected.includes(v))
    if (picked.length !== new Set(answer.selected).size) return null
    if (!question.multiple && picked.length > 1) return null
    if (picked.length > 0) content[question.key] = question.multiple ? picked : picked[0]!

    const custom = answer.custom?.trim()
    if (!custom) continue
    if (!question.customKey) return null
    content[question.customKey] = custom
  }
  return content
}

/** Reads the `answers` of a request body; null when the shape is wrong. */
export function readQuestionAnswers(value: unknown): ChatQuestionAnswers | null {
  const raw = asObject(value)
  if (!raw) return null
  const answers: ChatQuestionAnswers = {}
  for (const [key, item] of Object.entries(raw)) {
    const answer = asObject(item)
    if (!answer || !Array.isArray(answer.selected)) return null
    if (!answer.selected.every((v): v is string => typeof v === 'string')) return null
    if (answer.custom !== undefined && typeof answer.custom !== 'string') return null
    answers[key] = {
      selected: answer.selected,
      ...(answer.custom ? { custom: answer.custom } : {}),
    }
  }
  return answers
}
