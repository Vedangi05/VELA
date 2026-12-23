// Pure helpers for on-device text reading (no native code), so they can be tested anywhere.

/** iOS wants a file:// URL; the Android module wants a plain path. */
export function toNativePath(uri: string, os: string): string {
  if (os === 'android' && uri.startsWith('file://')) {
    return decodeURIComponent(uri.replace(/^file:\/\//, ''));
  }
  return uri;
}

/** Splits into lines and keeps the ones that look like real label text (drops 1-letter noise). */
export function cleanLines(raw: string[]): string[] {
  return raw
    .flatMap((t) => t.split(/\r?\n/))
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter((t) => t.replace(/[^A-Za-z0-9]/g, '').length >= 2);
}
