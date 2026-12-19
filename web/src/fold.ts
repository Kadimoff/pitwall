/**
 * A card's name as it is compared: trimmed and in lower case. `İ` lowers to
 * `i` and a combining dot (U+0307), which is dropped, so «İşçi 1» and
 * «işçi 1» are one name, as the server compares them (T-172, T-174).
 */
export function foldName(name: unknown): string {
  return String(name ?? '').trim().toLowerCase().replace(/\u0307/g, '')
}
