const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** A browser that cannot write WebP saves another type; the name must then say so. */
export function nameForType(fileName: string, from: string, to: string): string {
  if (from === to) return fileName;
  return `${fileName.replace(/\.[a-z]{3,4}$/i, '')}.${EXTENSIONS[to]}`;
}
