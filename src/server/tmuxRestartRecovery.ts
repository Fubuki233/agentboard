// tmuxRestartRecovery.ts - Pick agent sessions killed by a tmux server restart.
//
// A machine reboot takes the tmux server (and every agent pane) with it. On
// the next start the DB still lists those sessions as live. When agentboard
// had to recreate the base tmux session from scratch, any live session whose
// window is gone died with the old server and is a candidate for auto-resume.

export interface TmuxRestartCandidate {
  sessionId: string
  currentWindow: string | null
}

export function selectSessionsKilledByTmuxRestart(input: {
  tmuxServerRestarted: boolean
  activeSessions: TmuxRestartCandidate[]
  liveWindows: string[] | null
}): string[] {
  // An unknown window listing is not evidence of loss; never guess.
  if (!input.tmuxServerRestarted || input.liveWindows === null) {
    return []
  }
  const live = new Set(input.liveWindows)
  return input.activeSessions
    .filter((session) => session.currentWindow !== null && !live.has(session.currentWindow))
    .map((session) => session.sessionId)
}
