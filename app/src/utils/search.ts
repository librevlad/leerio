/** Names as people order them: "Том 2" before "Том 10" */
export const compareNames = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase()

/** Every word of the query is somewhere in the fields. A query of spaces is no query. */
export function matchesQuery(query: string, ...fields: (string | undefined)[]): boolean {
  const haystack = normalize(fields.filter(Boolean).join(' '))
  return normalize(query)
    .split(/\s+/)
    .every((word) => haystack.includes(word))
}
