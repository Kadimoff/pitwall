/**
 * Each person's colour on a team board (D-019, T-161): the place they have in
 * the team list (root first, then in the order they were added) picks one of
 * eight, so a person has the same colour on every page.
 */
export const PEOPLE_COLORS = ['#ff7a45', '#4fb3d9', '#4cc38a', '#e7689b', '#8b7cf6', '#efb45c', '#3fc1b0', '#d4544f'] as const

export function colorOf(name: string, people: readonly { name: string }[]): string {
  const index = people.findIndex((person) => person.name === name)
  if (index >= 0) return PEOPLE_COLORS[index % PEOPLE_COLORS.length]
  // Someone the list does not have (yet): a colour from the name, the same everywhere.
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return PEOPLE_COLORS[hash % PEOPLE_COLORS.length]
}
