import { describe, expect, test } from 'bun:test'
import { terminalLaunch } from './terminalLaunch'

describe('terminalLaunch', () => {
  test('primes native scrollback before attaching through the dedicated TERM', () => {
    expect(terminalLaunch({
      sessionName: 'group',
      historyTarget: 'group:@7',
      attachTarget: 'group',
    })).toEqual({
      shellPath: 'sh',
      shellArgs: [
        '-lc',
        'tmux capture-pane -p -e -S -100000 -t "$1"; terminal_size=$(stty size 2>/dev/null || printf \'24 80\'); terminal_rows=${terminal_size%% *}; case "$terminal_rows" in \'\'|*[!0-9]*) terminal_rows=24;; esac; if [ "$terminal_rows" -gt 160 ]; then terminal_rows=160; fi; padding_rows=$(($terminal_rows + 4)); i=0; while [ "$i" -lt "$padding_rows" ]; do printf \'\\n\'; i=$((i + 1)); done; exec env TERM="$2" tmux -u attach-session -t "$3"',
        'agentboard-vscode',
        'group:@7',
        'agentboard-vscode',
        'group',
      ],
    })
  })
})
