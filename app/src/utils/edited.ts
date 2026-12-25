/** The entry being changed stays on the screen, though another device has deleted it or a search no longer finds it */
export function withEdited<T extends { id: unknown }>(list: T[], edited: T | null): T[] {
  return !edited || list.some(({ id }) => id === edited.id) ? list : [edited, ...list]
}
