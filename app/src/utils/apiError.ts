/** The server answered with an error. `message` is for logs; people read `errorText`. */
export class ApiError extends Error {
  readonly status: number
  readonly detail: string

  constructor(status: number, detail: string) {
    super(`${status}: ${detail}`)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

export async function toApiError(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => res.statusText)
  try {
    const { detail } = JSON.parse(text) as { detail?: unknown }
    if (typeof detail === 'string') return new ApiError(res.status, detail)
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, text)
}

/** Both protocol 4 and 5 return this exact detail. Ordinary 503s must stay ordinary failures. */
export function isProtocolMismatch(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 503 || error.status === 426) &&
    error.detail === 'This version of the app is too old'
  )
}
