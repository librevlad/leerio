/** The test account: E2E_EMAIL and E2E_PASSWORD. A server started by Playwright creates it as its admin. */
function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Set ${name} to run the E2E tests`)
  return value
}

export const credentials = () => ({ email: required('E2E_EMAIL'), password: required('E2E_PASSWORD') })
