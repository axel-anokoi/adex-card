export function matchesImageSignature(mime: string, b: Uint8Array): boolean {
  const starts = (sig: number[], offset = 0) =>
    b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
  switch (mime) {
    case "image/jpeg":
      return starts([0xff, 0xd8, 0xff]);
    case "image/png":
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/gif":
      // "GIF87a" or "GIF89a"
      return starts([0x47, 0x49, 0x46, 0x38]) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61;
    case "image/webp":
      // "RIFF" .... "WEBP"
      return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8);
    default:
      return false;
  }
}

