/** The column that says who wrote a record's own `notes`. Empty while the text stays the same. */
export function notesAuthor(
  userId: string,
  before: string | null | undefined,
  notes: string | null | undefined,
): { notesBy?: string | null } {
  if (notes === undefined || notes === (before ?? null)) return {};
  return { notesBy: notes === null ? null : userId };
}
