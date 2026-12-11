export async function collectPages<T>(read: (cursor?: string) => Promise<{
  entries: T[];
  pageInfo: { nextCursor: string | null };
}>): Promise<T[]> {
  const entries: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    for (const entry of page.entries) entries.push(entry);
    cursor = page.pageInfo.nextCursor ?? undefined;
    if (cursor) {
      if (seen.has(cursor)) throw new Error("Pagination did not advance");
      seen.add(cursor);
    }
  } while (cursor);
  return entries;
}
