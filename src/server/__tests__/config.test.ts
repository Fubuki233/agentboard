import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import os from 'node:os'

const ORIGINAL_ENV = {
  PORT: process.env.PORT,
  HOSTNAME: process.env.HOSTNAME,
  TMUX_SESSION: process.env.TMUX_SESSION,
  REFRESH_INTERVAL_MS: process.env.REFRESH_INTERVAL_MS,
  DISCOVER_PREFIXES: process.env.DISCOVER_PREFIXES,
  PRUNE_WS_SESSIONS: process.env.PRUNE_WS_SESSIONS,
  TERMINAL_MODE: process.env.TERMINAL_MODE,
  TERMINAL_MONITOR_TARGETS: process.env.TERMINAL_MONITOR_TARGETS,
  TLS_CERT: process.env.TLS_CERT,
  TLS_KEY: process.env.TLS_KEY,
  AGENTBOARD_LOG_POLL_MS: process.env.AGENTBOARD_LOG_POLL_MS,
  AGENTBOARD_LOG_POLL_MAX: process.env.AGENTBOARD_LOG_POLL_MAX,
  AGENTBOARD_RG_THREADS: process.env.AGENTBOARD_RG_THREADS,
  AGENTBOARD_LOG_MATCH_WORKER: process.env.AGENTBOARD_LOG_MATCH_WORKER,
  AGENTBOARD_LOG_MATCH_PROFILE: process.env.AGENTBOARD_LOG_MATCH_PROFILE,
  AGENTBOARD_LOG_WATCH_MODE: process.env.AGENTBOARD_LOG_WATCH_MODE,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
  CLAUDE_RESUME_CMD: process.env.CLAUDE_RESUME_CMD,
  CODEX_RESUME_CMD: process.env.CODEX_RESUME_CMD,
  PI_RESUME_CMD: process.env.PI_RESUME_CMD,
  AGENTBOARD_HOST: process.env.AGENTBOARD_HOST,
  AGENTBOARD_SYSTEM_USERS: process.env.AGENTBOARD_SYSTEM_USERS,
  AGENTBOARD_SYSTEM_USER_SSH_HOST: process.env.AGENTBOARD_SYSTEM_USER_SSH_HOST,
  AGENTBOARD_SYSTEM_USER_SSH_PORT: process.env.AGENTBOARD_SYSTEM_USER_SSH_PORT,
  AGENTBOARD_SYSTEM_USER_SSH_OPTS: process.env.AGENTBOARD_SYSTEM_USER_SSH_OPTS,
  AGENTBOARD_REMOTE_HOSTS: process.env.AGENTBOARD_REMOTE_HOSTS,
  AGENTBOARD_REMOTE_POLL_MS: process.env.AGENTBOARD_REMOTE_POLL_MS,
  AGENTBOARD_REMOTE_TIMEOUT_MS: process.env.AGENTBOARD_REMOTE_TIMEOUT_MS,
  AGENTBOARD_REMOTE_STALE_MS: process.env.AGENTBOARD_REMOTE_STALE_MS,
  AGENTBOARD_REMOTE_SSH_OPTS: process.env.AGENTBOARD_REMOTE_SSH_OPTS,
  AGENTBOARD_REMOTE_ALLOW_CONTROL: process.env.AGENTBOARD_REMOTE_ALLOW_CONTROL,
  AGENTBOARD_TMUX_TIMEOUT_MS: process.env.AGENTBOARD_TMUX_TIMEOUT_MS,
  AGENTBOARD_TMUX_MUTATION_TIMEOUT_MS: process.env.AGENTBOARD_TMUX_MUTATION_TIMEOUT_MS,
  AGENTBOARD_PASTE_IMAGE_MAX_BYTES: process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES,
  AGENTBOARD_AUTH_USERNAME: process.env.AGENTBOARD_AUTH_USERNAME,
  AGENTBOARD_AUTH_PASSWORD_HASH: process.env.AGENTBOARD_AUTH_PASSWORD_HASH,
  AGENTBOARD_AUTH_SESSION_HOURS: process.env.AGENTBOARD_AUTH_SESSION_HOURS,
  AGENTBOARD_AUTH_SECURE_COOKIE: process.env.AGENTBOARD_AUTH_SECURE_COOKIE,
  AGENTBOARD_ALLOWED_HOSTS: process.env.AGENTBOARD_ALLOWED_HOSTS,
  AGENTBOARD_ALLOWED_ORIGINS: process.env.AGENTBOARD_ALLOWED_ORIGINS,
  AGENTBOARD_SERVER_URLS: process.env.AGENTBOARD_SERVER_URLS,
  AGENTBOARD_DEFAULT_URLS: process.env.AGENTBOARD_DEFAULT_URLS,
}

const ENV_KEYS = Object.keys(ORIGINAL_ENV) as Array<keyof typeof ORIGINAL_ENV>

function restoreEnv() {
  for (const key of ENV_KEYS) {
    const value = ORIGINAL_ENV[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

async function loadConfig(tag: string) {
  const modulePath = `../config?${tag}`
  const module = await import(modulePath)
  return module.config as {
    port: number
    hostname: string
    tmuxSession: string
    refreshIntervalMs: number
    discoverPrefixes: string[]
    pruneWsSessions: boolean
    terminalMode: string
    terminalMonitorTargets: boolean
    terminalColorsEnabled: boolean
    tlsCert: string
    tlsKey: string
    logPollIntervalMs: number
    logPollMax: number
    rgThreads: number
    logMatchWorker: boolean
    logMatchProfile: boolean
    logWatchMode: 'watch' | 'poll'
    claudeConfigDir: string
    codexHomeDir: string
    claudeResumeCmd: string
    codexResumeCmd: string
    piResumeCmd: string
    hostLabel: string
    localSystemUser: string
    systemUsers: string[]
    systemUserSshHost: string
    systemUserSshPort: number
    systemUserSshOpts: string
    remoteHosts: string[]
    remotePollMs: number
    remoteTimeoutMs: number
    remoteStaleMs: number
    remoteSshOpts: string
    remoteAllowControl: boolean
    tmuxTimeoutMs: number
    tmuxMutationTimeoutMs: number
    pasteImageMaxBytes: number
    authUsername: string
    authPasswordHash: string
    authSessionTtlMs: number
    authSecureCookie: boolean
    authAllowedHosts: string[]
    authAllowedOrigins: string[]
    backendServerUrls: string[]
  }
}

afterEach(() => {
  restoreEnv()
})

describe('config', () => {
  test('uses defaults when env is unset', async () => {
    for (const key of ENV_KEYS) {
      delete process.env[key]
    }

    const config = await loadConfig('defaults')
    expect(config.port).toBe(4040)
    expect(config.hostname).toBe('127.0.0.1')
    expect(config.tmuxSession).toBe('agentboard')
    expect(config.refreshIntervalMs).toBe(2000)
    expect(config.discoverPrefixes).toEqual([])
    expect(config.pruneWsSessions).toBe(true)
    expect(config.terminalMode).toBe('pty')
    expect(config.terminalMonitorTargets).toBe(true)
    expect(config.terminalColorsEnabled).toBe(true)
    expect(config.tlsCert).toBe('')
    expect(config.tlsKey).toBe('')
    expect(config.logPollIntervalMs).toBe(5000)
    expect(config.logPollMax).toBe(25)
    expect(config.rgThreads).toBe(1)
    expect(config.logMatchWorker).toBe(true)
    expect(config.logMatchProfile).toBe(false)
    expect(config.logWatchMode).toBe('watch')
    expect(config.claudeResumeCmd).toBe('claude --resume {sessionId}')
    expect(config.codexResumeCmd).toBe('codex resume {sessionId}')
    expect(config.piResumeCmd).toBe('pi --session {logFilePath}')
    expect(config.hostLabel).toBe(os.hostname())
    expect(config.localSystemUser).toBe(os.userInfo().username)
    expect(config.systemUsers).toEqual([os.userInfo().username])
    expect(config.systemUserSshHost).toBe('127.0.0.1')
    expect(config.systemUserSshPort).toBe(22)
    expect(config.systemUserSshOpts).toBe('')
    expect(config.remoteHosts).toEqual([])
    expect(config.remotePollMs).toBe(15000)
    expect(config.remoteTimeoutMs).toBe(4000)
    expect(config.remoteStaleMs).toBe(45000)
    expect(config.remoteSshOpts).toBe('')
    expect(config.remoteAllowControl).toBe(false)
    expect(config.tmuxTimeoutMs).toBe(3000)
    expect(config.tmuxMutationTimeoutMs).toBe(15000)
    expect(config.pasteImageMaxBytes).toBe(40 * 1024 * 1024)
    expect(config.authUsername).toBe('agentboard')
    expect(config.authPasswordHash).toBe('')
    expect(config.authSessionTtlMs).toBe(12 * 60 * 60 * 1000)
    expect(config.authSecureCookie).toBe(false)
    expect(config.authAllowedHosts).toEqual([])
    expect(config.authAllowedOrigins).toEqual([])
    expect(config.backendServerUrls).toEqual([])
  })

  test('parses env overrides and trims discover prefixes', async () => {
    process.env.PORT = '9090'
    process.env.HOSTNAME = '127.0.0.1'
    process.env.TMUX_SESSION = 'demo'
    process.env.REFRESH_INTERVAL_MS = '3000'
    process.env.DISCOVER_PREFIXES = ' alpha, beta ,,gamma '
    process.env.PRUNE_WS_SESSIONS = 'false'
    process.env.TERMINAL_MODE = 'pipe-pane'
    process.env.TERMINAL_MONITOR_TARGETS = 'false'
    process.env.TLS_CERT = '/tmp/cert.pem'
    process.env.TLS_KEY = '/tmp/key.pem'
    process.env.AGENTBOARD_LOG_POLL_MS = '7000'
    process.env.AGENTBOARD_LOG_POLL_MAX = '123'
    process.env.AGENTBOARD_RG_THREADS = '4'
    process.env.AGENTBOARD_LOG_MATCH_WORKER = 'false'
    process.env.AGENTBOARD_LOG_MATCH_PROFILE = 'true'
    process.env.AGENTBOARD_LOG_WATCH_MODE = 'poll'
    process.env.CLAUDE_CONFIG_DIR = '/tmp/claude'
    process.env.CODEX_HOME = '/tmp/codex'
    process.env.CLAUDE_RESUME_CMD = 'claude --resume={sessionId}'
    process.env.CODEX_RESUME_CMD = 'codex --resume={sessionId}'
    process.env.PI_RESUME_CMD = 'pi --session={logFilePath}'
    process.env.AGENTBOARD_HOST = 'blade'
    process.env.AGENTBOARD_SYSTEM_USERS = 'zyh,sr,root,mzt,zyh'
    process.env.AGENTBOARD_SYSTEM_USER_SSH_HOST = 'localhost'
    process.env.AGENTBOARD_SYSTEM_USER_SSH_PORT = '233'
    process.env.AGENTBOARD_SYSTEM_USER_SSH_OPTS = '-o StrictHostKeyChecking=yes'
    process.env.AGENTBOARD_REMOTE_HOSTS = 'mba,carbon,worm'
    process.env.AGENTBOARD_REMOTE_POLL_MS = '12000'
    process.env.AGENTBOARD_REMOTE_TIMEOUT_MS = '9000'
    process.env.AGENTBOARD_REMOTE_STALE_MS = '50000'
    process.env.AGENTBOARD_REMOTE_SSH_OPTS = '-o StrictHostKeyChecking=accept-new'
    process.env.AGENTBOARD_REMOTE_ALLOW_CONTROL = 'true'
    process.env.AGENTBOARD_TMUX_TIMEOUT_MS = '4500'
    process.env.AGENTBOARD_TMUX_MUTATION_TIMEOUT_MS = '12000'
    process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES = '4096'
    process.env.AGENTBOARD_AUTH_USERNAME = 'operator'
    process.env.AGENTBOARD_AUTH_PASSWORD_HASH = '$argon2id$example'
    process.env.AGENTBOARD_AUTH_SESSION_HOURS = '24'
    process.env.AGENTBOARD_AUTH_SECURE_COOKIE = 'true'
    process.env.AGENTBOARD_ALLOWED_HOSTS = 'console.example.com, 100.64.0.4 '
    process.env.AGENTBOARD_ALLOWED_ORIGINS = 'https://console.example.com, https://console-alt.example.com '
    process.env.AGENTBOARD_SERVER_URLS = ' https://console.example.com/, http://192.0.2.10:4040/path/, invalid, https://ignored.example '

    const config = await loadConfig('overrides')
    expect(config.port).toBe(9090)
    expect(config.hostname).toBe('127.0.0.1')
    expect(config.tmuxSession).toBe('demo')
    expect(config.refreshIntervalMs).toBe(3000)
    expect(config.discoverPrefixes).toEqual(['alpha', 'beta', 'gamma'])
    expect(config.pruneWsSessions).toBe(false)
    expect(config.terminalMode).toBe('pipe-pane')
    expect(config.terminalMonitorTargets).toBe(false)
    expect(config.tlsCert).toBe('/tmp/cert.pem')
    expect(config.tlsKey).toBe('/tmp/key.pem')
    expect(config.logPollIntervalMs).toBe(7000)
    expect(config.logPollMax).toBe(123)
    expect(config.rgThreads).toBe(4)
    expect(config.logMatchWorker).toBe(false)
    expect(config.logMatchProfile).toBe(true)
    expect(config.logWatchMode).toBe('poll')
    expect(config.claudeConfigDir).toBe('/tmp/claude')
    expect(config.codexHomeDir).toBe('/tmp/codex')
    expect(config.claudeResumeCmd).toBe('claude --resume={sessionId}')
    expect(config.codexResumeCmd).toBe('codex --resume={sessionId}')
    expect(config.piResumeCmd).toBe('pi --session={logFilePath}')
    expect(config.hostLabel).toBe('blade')
    expect(config.systemUsers).toEqual(['zyh', 'sr', 'mzt'])
    expect(config.systemUserSshHost).toBe('localhost')
    expect(config.systemUserSshPort).toBe(233)
    expect(config.systemUserSshOpts).toBe('-o StrictHostKeyChecking=yes')
    expect(config.remoteHosts).toEqual(['mba', 'carbon', 'worm'])
    expect(config.remotePollMs).toBe(12000)
    expect(config.remoteTimeoutMs).toBe(9000)
    expect(config.remoteStaleMs).toBe(50000)
    expect(config.remoteSshOpts).toBe('-o StrictHostKeyChecking=accept-new')
    expect(config.remoteAllowControl).toBe(true)
    expect(config.tmuxTimeoutMs).toBe(4500)
    expect(config.tmuxMutationTimeoutMs).toBe(12000)
    expect(config.pasteImageMaxBytes).toBe(4096)
    expect(config.authUsername).toBe('operator')
    expect(config.authPasswordHash).toBe('$argon2id$example')
    expect(config.authSessionTtlMs).toBe(24 * 60 * 60 * 1000)
    expect(config.authSecureCookie).toBe(true)
    expect(config.authAllowedHosts).toEqual(['console.example.com', '100.64.0.4'])
    expect(config.authAllowedOrigins).toEqual([
      'https://console.example.com',
      'https://console-alt.example.com',
    ])
    expect(config.backendServerUrls).toEqual([
      'https://console.example.com',
      'http://192.0.2.10:4040/path',
    ])
  })

  test('sign-ins can last a year and no longer', async () => {
    process.env.AGENTBOARD_AUTH_SESSION_HOURS = String(24 * 365)
    expect((await loadConfig('year-session')).authSessionTtlMs).toBe(365 * 24 * 60 * 60 * 1000)
    process.env.AGENTBOARD_AUTH_SESSION_HOURS = String(24 * 1000)
    expect((await loadConfig('capped-session')).authSessionTtlMs).toBe(365 * 24 * 60 * 60 * 1000)
  })

  test('ignores ambient HOSTNAME that echoes the machine hostname', async () => {
    process.env.HOSTNAME = os.hostname()
    delete process.env.AGENTBOARD_REMOTE_HOSTS
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const config = await loadConfig('ambient-hostname')
      expect(config.hostname).toBe('127.0.0.1')
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('treats empty HOSTNAME as unset', async () => {
    process.env.HOSTNAME = ''

    const config = await loadConfig('empty-hostname')
    expect(config.hostname).toBe('127.0.0.1')
  })

  test('honors deliberately set HOSTNAME values', async () => {
    process.env.HOSTNAME = '0.0.0.0'
    delete process.env.AGENTBOARD_REMOTE_HOSTS
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const config = await loadConfig('deliberate-hostname')
      expect(config.hostname).toBe('0.0.0.0')
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('keeps honoring HOSTNAME=localhost', async () => {
    process.env.HOSTNAME = 'localhost'

    const config = await loadConfig('localhost-hostname')
    expect(config.hostname).toBe('localhost')
  })

  test('defaults to watch mode for invalid AGENTBOARD_LOG_WATCH_MODE', async () => {
    process.env.AGENTBOARD_LOG_WATCH_MODE = 'invalid'

    const config = await loadConfig('invalid-watch-mode')
    expect(config.logWatchMode).toBe('watch')
  })

  test('falls back to default paste image cap for invalid values', async () => {
    process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES = '0'
    expect((await loadConfig('paste-zero')).pasteImageMaxBytes).toBe(40 * 1024 * 1024)

    process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES = '-1'
    expect((await loadConfig('paste-negative')).pasteImageMaxBytes).toBe(40 * 1024 * 1024)

    process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES = 'lots'
    expect((await loadConfig('paste-nan')).pasteImageMaxBytes).toBe(40 * 1024 * 1024)

    process.env.AGENTBOARD_PASTE_IMAGE_MAX_BYTES = '1024.9'
    expect((await loadConfig('paste-fractional')).pasteImageMaxBytes).toBe(1024)
  })
})
