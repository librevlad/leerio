import { version } from '../../package.json'

/** The number the build was given: the same as in Google Play */
export const APP_VERSION: string = import.meta.env.VITE_VERSION || version
