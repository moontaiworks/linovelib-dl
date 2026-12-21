/** `001 Volume title 2848-142747.epub`: catalog position, title, book and volume ids. */
export function volumeFileName(
  position: number,
  title: string,
  bookId: string,
  volumeId: string,
): string {
  return `${String(position).padStart(3, "0")} ${safeFileName(title)} ${bookId}-${volumeId}.epub`;
}

/** Replaces characters that are not allowed in file names on common systems. */
export function safeFileName(value: string): string {
  const cleaned = value
    // eslint-disable-next-line no-control-regex -- control characters are not allowed in file names
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return cleaned.slice(0, 150) || "untitled";
}
