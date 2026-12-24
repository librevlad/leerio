import { ErrorCodes } from 'vue'

type Origins = [code: ErrorCodes, phrase: string][]

const DRAWING: Origins = [
  [ErrorCodes.SETUP_FUNCTION, 'setup function'],
  [ErrorCodes.RENDER_FUNCTION, 'render function'],
  [ErrorCodes.COMPONENT_UPDATE, 'component update'],
]
const HANDLERS: Origins = [
  [ErrorCodes.NATIVE_EVENT_HANDLER, 'native event handler'],
  [ErrorCodes.COMPONENT_EVENT_HANDLER, 'component event handler'],
]

/** Vue tells where an error came from with a phrase in development and with a numbered link in production */
const cameFrom = (info: string, origins: Origins) =>
  origins.some(([code, phrase]) => info === phrase || info.endsWith(`#runtime-${code}`))

/** The screen could not be drawn. After any other error what is on it still works. */
export const breaksScreen = (info: string) => cameFrom(info, DRAWING)

/** Something the person has just pressed did not work */
export const isActionError = (info: string) => cameFrom(info, HANDLERS)
