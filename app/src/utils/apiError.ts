/** The server answered with an error. `message` is for logs; people read `errorText`. */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, detail: string) {
    super(`${status}: ${detail}`)
    this.name = 'ApiError'
    this.status = status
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
