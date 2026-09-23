import type { TerminalGroup } from './terminalGroupManager'
import { VS_CODE_TMUX_TERM } from './terminalTerminfo'

const HISTORY_LINES = 100_000
const LIVE_SCREEN_PADDING_ROWS = 4

/**
 * Prime native VS Code scrollback before attaching the live tmux client. The
 * One live screen plus a small margin moves the latest captured rows
 * above tmux's initial redraw, without leaving a large empty scrollback gap.
 * Positional shell arguments keep all tmux target values out of shell syntax.
 */
export function terminalLaunch(
  group: TerminalGroup,
): {
  shellPath: string
  shellArgs: string[]
} {
  return {
    shellPath: 'sh',
    shellArgs: [
      '-lc',
      `tmux capture-pane -p -e -S -${HISTORY_LINES} -t "$1"; terminal_size=$(stty size 2>/dev/null || printf '24 80'); terminal_rows=${'$'}{terminal_size%% *}; case "$terminal_rows" in ''|*[!0-9]*) terminal_rows=24;; esac; if [ "$terminal_rows" -gt 160 ]; then terminal_rows=160; fi; padding_rows=$((${ '$' }terminal_rows + ${LIVE_SCREEN_PADDING_ROWS})); i=0; while [ "$i" -lt "$padding_rows" ]; do printf '\\n'; i=$((i + 1)); done; exec env TERM="$2" tmux -u attach-session -t "$3"`,
      'agentboard-vscode',
      group.historyTarget,
      VS_CODE_TMUX_TERM,
      group.attachTarget,
    ],
  }
}
