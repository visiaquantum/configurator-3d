const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * The test a search field applies to the texts of a list: every word typed
 * must appear, in any order, whatever the case and the accents. An empty
 * query matches everything.
 */
export function searchMatcher(query: string): (text: string) => boolean {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return () => true
  return (text) => {
    const folded = fold(text)
    return words.every((word) => folded.includes(word))
  }
}
