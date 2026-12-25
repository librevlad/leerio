/** Public addresses of the product: build settings (VITE_*), production values by default. */
const env = import.meta.env

export const APP_URL: string = env.VITE_APP_URL || 'https://app.leerio.app'
export const DMCA_EMAIL: string = env.VITE_DMCA_EMAIL || 'dmca@leerio.app'
