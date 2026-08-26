/**
 * Copy text to clipboard using a textarea fallback for broad browser/mobile support.
 * Falls back to navigator.clipboard if execCommand is unavailable.
 */
export function copyText(text: string): void {
  let textarea: HTMLTextAreaElement | null = null
  try {
    textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    if (!document.execCommand('copy')) throw 0
    return
  } catch {
    void navigator.clipboard?.writeText(text).catch(() => {})
  } finally {
    if (textarea) {
      try {
        document.body.removeChild(textarea)
      } catch {
        // The fallback may fail before the textarea is attached.
      }
    }
  }
}
