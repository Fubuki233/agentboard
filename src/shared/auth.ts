export interface AuthStatusResponse {
  required: boolean
  authenticated: boolean
  username?: string
  systemUsers?: string[]
  defaultSystemUser?: string
}

export interface AuthErrorResponse {
  error: string
  retryAfterSeconds?: number
}

export interface LoginRequest {
  username: string
  password: string
}
