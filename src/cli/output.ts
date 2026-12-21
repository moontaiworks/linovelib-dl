import type { DownloadResult } from "../pipeline/download.ts";
import type { BookOverview } from "../pipeline/overview.ts";

export function printOverview(overview: BookOverview): string {
  const { info } = overview;
  const lines = [
    `${info.title} (${info.bookId})`,
    info.author ? `Author: ${info.author}` : "",
    info.status ? `Status: ${info.status}` : "",
    info.tags.length > 0 ? `Tags: ${info.tags.join(", ")}` : "",
    info.url,
    "",
    "Volumes:",
    ...overview.volumes.map((volume) => {
      const cached =
        volume.downloadedChapters > 0
          ? `, ${volume.downloadedChapters}/${volume.chapters} downloaded`
          : "";
      return `${String(volume.position).padStart(3)}  ${volume.title}  (${volume.chapters} chapters${cached})`;
    }),
  ];
  return `${lines.filter((line, index) => line !== "" || index === 5).join("\n")}\n`;
}

export function printDownload(result: DownloadResult): string {
  const lines = result.volumes.map((volume) => {
    const missing =
      volume.missingImages > 0
        ? `, ${volume.missingImages} images missing`
        : "";
    const state = volume.status === "unchanged" ? " (unchanged)" : "";
    return `${volume.path}${state}  [${volume.chapters} chapters, ${volume.images} images${missing}]`;
  });
  if (result.warnings.length > 0) {
    lines.push(`${result.warnings.length} warning(s); see above.`);
  }
  return `${lines.join("\n")}\n`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}
