/** Saves a downloaded file (an .xlsx from the backend) with this name. */
export function saveBlob(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A failed blob request still carries the backend's JSON ApiResponse. */
export async function readBlobMessage(body: unknown): Promise<string | null> {
  try {
    if (body instanceof Blob) {
      const parsed = JSON.parse(await body.text());
      return typeof parsed?.message === 'string' ? parsed.message : null;
    }
  } catch {
    return null;
  }
  return null;
}

/** YYYY-MM-DD in the user's own time zone (toISOString is UTC). */
export function localDate(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
