/**
 * Pure binary color profile & channel inspector for JPEG, PNG, and WEBP files.
 * Detects real CMYK/YCCK JPEGs, Grayscale images, embedded ICC profiles
 * (sRGB, Display P3, Adobe RGB, ProPhoto RGB, CMYK SWOP/FOGRA), and PNG sRGB/iCCP/cICP chunks
 * BEFORE Canvas 2D silently re-encodes pixels into browser sRGB.
 */

export interface ColorProfileInspection {
  colorSpace: 'RGB' | 'CMYK' | 'Неизвестно';
  /** Human-readable Russian/standard profile description */
  profileName: string;
  /** True when binary headers were successfully parsed */
  verified: boolean;
  /** True when the embedded profile is a wide-gamut RGB space (e.g. Display P3, Adobe RGB) rather than sRGB */
  isWideGamut: boolean;
  /** Raw ICC 4-byte color space signature if an ICC profile header was found */
  iccColorSpace?: string;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  const end = Math.min(bytes.length, start + len);
  let out = '';
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : '';
  }
  return out;
}

function readUint16BE(bytes: Uint8Array, off: number): number {
  return (bytes[off] << 8) | bytes[off + 1];
}

function readUint32BE(bytes: Uint8Array, off: number): number {
  return (
    ((bytes[off] << 24) >>> 0) +
    (bytes[off + 1] << 16) +
    (bytes[off + 2] << 8) +
    bytes[off + 3]
  );
}

function classifyProfileHint(text: string): {
  label: string;
  isWideGamut: boolean;
  isCmyk: boolean;
} | null {
  const lower = text.toLowerCase();
  if (/cmyk|fogra|swop|japan color|coated|uncoated|gracol|euroscale/.test(lower)) {
    return { label: 'CMYK (ICC)', isWideGamut: false, isCmyk: true };
  }
  if (/display\s*p3|apple\s*p3|dci[\s-]*p3/.test(lower)) {
    return { label: 'Display P3 (ICC)', isWideGamut: true, isCmyk: false };
  }
  if (/adobe\s*rgb|adobergb/.test(lower)) {
    return { label: 'Adobe RGB (ICC)', isWideGamut: true, isCmyk: false };
  }
  if (/prophoto|romm\s*rgb/.test(lower)) {
    return { label: 'ProPhoto RGB (ICC)', isWideGamut: true, isCmyk: false };
  }
  if (/rec\.?\s*2020|bt\.?\s*2020/.test(lower)) {
    return { label: 'Rec.2020 (ICC)', isWideGamut: true, isCmyk: false };
  }
  if (/srgb|iec\s*61966/.test(lower)) {
    return { label: 'sRGB (ICC)', isWideGamut: false, isCmyk: false };
  }
  return null;
}

/**
 * Parses an ICC profile header (128 bytes minimum; color space signature at offset 16..20)
 * and scans the first 2 KB of ASCII strings for common profile names.
 */
function parseIccProfile(icc: Uint8Array): ColorProfileInspection | null {
  if (icc.length < 24) return null;
  const sig = readAscii(icc, 16, 4).trim().toUpperCase();
  const textScan = readAscii(icc, 0, Math.min(icc.length, 2048));
  // Also scan UTF-16BE ASCII characters (ICC v4 `mluc` description tags encode ASCII with 0x00 high byte)
  let utf16Scan = '';
  const scanEnd = Math.min(icc.length - 1, 2048);
  for (let i = 128; i < scanEnd; i += 2) {
    if (icc[i] === 0 && icc[i + 1] >= 32 && icc[i + 1] <= 126) {
      utf16Scan += String.fromCharCode(icc[i + 1]);
    } else if (icc[i + 1] === 0 && icc[i] >= 32 && icc[i] <= 126) {
      utf16Scan += String.fromCharCode(icc[i]);
    }
  }
  const hint = classifyProfileHint(`${textScan} ${utf16Scan}`);

  if (sig === 'CMYK' || hint?.isCmyk) {
    return {
      colorSpace: 'CMYK',
      profileName: 'CMYK (ICC-профиль)',
      verified: true,
      isWideGamut: false,
      iccColorSpace: sig || 'CMYK',
    };
  }
  if (sig === 'GRAY') {
    return {
      colorSpace: 'Неизвестно',
      profileName: 'Grayscale (ICC)',
      verified: true,
      isWideGamut: false,
      iccColorSpace: 'GRAY',
    };
  }
  if (sig === 'RGB') {
    if (hint) {
      return {
        colorSpace: 'RGB',
        profileName: hint.label,
        verified: true,
        isWideGamut: hint.isWideGamut,
        iccColorSpace: 'RGB',
      };
    }
    return {
      colorSpace: 'RGB',
      profileName: 'RGB (встроенный ICC)',
      verified: true,
      isWideGamut: false,
      iccColorSpace: 'RGB',
    };
  }
  if (sig && /^[A-Z0-9]{3,4}$/.test(sig)) {
    return {
      colorSpace: 'Неизвестно',
      profileName: `${sig} (ICC)`,
      verified: true,
      isWideGamut: false,
      iccColorSpace: sig,
    };
  }
  return null;
}

function inspectJpeg(bytes: Uint8Array): ColorProfileInspection {
  let offset = 2;
  let sofComponents = 0;
  let adobeTransform: number | null = null;
  const iccChunks = new Map<number, Uint8Array>();

  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    // Skip fill 0xFF bytes
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset++;

    // EOI / SOS end header region
    if (marker === 0xd9 || marker === 0xda) break;
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > bytes.length) break;
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) break;

    const payloadStart = offset + 2;
    const payloadLen = segLen - 2;

    // SOF0 / SOF1 / SOF2 / SOF3 -> component count at payload + 5
    if (
      (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) &&
      payloadLen >= 6
    ) {
      sofComponents = bytes[payloadStart + 5];
    }

    // APP14 Adobe marker ("Adobe\0" + version + flags + transform byte at +11)
    if (marker === 0xee && payloadLen >= 12) {
      const tag = readAscii(bytes, payloadStart, 5);
      if (tag === 'Adobe') {
        adobeTransform = bytes[payloadStart + 11];
      }
    }

    // APP2 ICC_PROFILE\0 seqNo totalNo
    if (marker === 0xe2 && payloadLen > 14) {
      const tag = readAscii(bytes, payloadStart, 11);
      if (tag === 'ICC_PROFILE' && bytes[payloadStart + 11] === 0) {
        const seq = bytes[payloadStart + 12];
        if (seq >= 1 && seq <= 16) {
          iccChunks.set(seq, bytes.subarray(payloadStart + 14, payloadStart + payloadLen));
        }
      }
    }

    offset += segLen;
  }

  // 1. Definite 4-channel CMYK / YCCK JPEG
  if (sofComponents === 4 || adobeTransform === 2) {
    return {
      colorSpace: 'CMYK',
      profileName: adobeTransform === 2 ? 'YCCK / CMYK (4 канала)' : 'CMYK (4 канала)',
      verified: true,
      isWideGamut: false,
    };
  }

  // 2. Embedded ICC profile (first chunk or assembled sequence)
  if (iccChunks.size > 0) {
    const ordered = Array.from(iccChunks.entries())
      .sort((a, b) => a[0] - b[0])
      .map((e) => e[1]);
    const totalLen = Math.min(8192, ordered.reduce((s, c) => s + c.length, 0));
    const joined = new Uint8Array(totalLen);
    let pos = 0;
    for (const chunk of ordered) {
      const take = Math.min(chunk.length, totalLen - pos);
      if (take <= 0) break;
      joined.set(chunk.subarray(0, take), pos);
      pos += take;
    }
    const iccResult = parseIccProfile(joined);
    if (iccResult) return iccResult;
  }

  // 3. Grayscale 1-channel JPEG
  if (sofComponents === 1) {
    return {
      colorSpace: 'Неизвестно',
      profileName: 'Grayscale (1 канал, нужен sRGB)',
      verified: true,
      isWideGamut: false,
    };
  }

  // 4. Standard 3-channel JPEG without embedded ICC tag (implicit sRGB in web/browsers)
  if (sofComponents === 3) {
    return {
      colorSpace: 'RGB',
      profileName: 'RGB без ICC (неявный sRGB)',
      verified: true,
      isWideGamut: false,
    };
  }

  return {
    colorSpace: 'Неизвестно',
    profileName: 'Профиль не распознан (декодировано в sRGB)',
    verified: false,
    isWideGamut: false,
  };
}

function inspectPng(bytes: Uint8Array): ColorProfileInspection {
  let offset = 8; // skip PNG signature
  let ihdrColorType: number | null = null;
  let hasSrgbChunk = false;
  let iccpName: string | null = null;
  let cicpPrimaries: number | null = null;

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = readAscii(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    if (dataStart + length > bytes.length) break;

    if (type === 'IHDR' && length >= 10) {
      ihdrColorType = bytes[dataStart + 9];
    } else if (type === 'sRGB') {
      hasSrgbChunk = true;
    } else if (type === 'iCCP' && length > 2) {
      // Null-terminated profile name (up to 79 bytes) before compression method byte
      let zeroIdx = dataStart;
      const limit = Math.min(dataStart + length, dataStart + 80);
      while (zeroIdx < limit && bytes[zeroIdx] !== 0) zeroIdx++;
      iccpName = readAscii(bytes, dataStart, zeroIdx - dataStart).trim();
    } else if (type === 'cICP' && length >= 4) {
      cicpPrimaries = bytes[dataStart];
    } else if (type === 'IDAT' || type === 'IEND') {
      break;
    }

    offset = dataStart + length + 4; // + CRC
  }

  if (iccpName) {
    const hint = classifyProfileHint(iccpName);
    if (hint?.isCmyk) {
      return {
        colorSpace: 'CMYK',
        profileName: `CMYK (${iccpName})`,
        verified: true,
        isWideGamut: false,
      };
    }
    if (hint) {
      return {
        colorSpace: 'RGB',
        profileName: hint.label,
        verified: true,
        isWideGamut: hint.isWideGamut,
      };
    }
    return {
      colorSpace: 'RGB',
      profileName: `ICC: ${iccpName}`,
      verified: true,
      isWideGamut: false,
    };
  }

  // cICP color primaries: 1 = BT.709/sRGB, 12 = Display P3, 9 = Rec.2020
  if (cicpPrimaries === 12) {
    return {
      colorSpace: 'RGB',
      profileName: 'Display P3 (cICP)',
      verified: true,
      isWideGamut: true,
    };
  }
  if (cicpPrimaries === 9) {
    return {
      colorSpace: 'RGB',
      profileName: 'Rec.2020 (cICP)',
      verified: true,
      isWideGamut: true,
    };
  }

  if (ihdrColorType === 0 || ihdrColorType === 4) {
    return {
      colorSpace: 'Неизвестно',
      profileName: ihdrColorType === 4 ? 'Grayscale + Alpha' : 'Grayscale (нужен sRGB)',
      verified: true,
      isWideGamut: false,
    };
  }

  if (hasSrgbChunk) {
    return {
      colorSpace: 'RGB',
      profileName: 'sRGB (подтверждён)',
      verified: true,
      isWideGamut: false,
    };
  }

  return {
    colorSpace: 'RGB',
    profileName: 'RGB без ICC (неявный sRGB)',
    verified: ihdrColorType !== null,
    isWideGamut: false,
  };
}

function inspectWebp(bytes: Uint8Array): ColorProfileInspection {
  let offset = 12; // skip RIFF <size> WEBP
  while (offset + 8 <= bytes.length) {
    const fourcc = readAscii(bytes, offset, 4);
    const size =
      bytes[offset + 4] |
      (bytes[offset + 5] << 8) |
      (bytes[offset + 6] << 16) |
      ((bytes[offset + 7] << 24) >>> 0);
    const dataStart = offset + 8;
    if (fourcc === 'ICCP' && size >= 24 && dataStart + size <= bytes.length) {
      const parsed = parseIccProfile(bytes.subarray(dataStart, dataStart + Math.min(size, 8192)));
      if (parsed) return parsed;
    }
    const padded = size + (size & 1);
    if (padded <= 0) break;
    offset = dataStart + padded;
  }
  return {
    colorSpace: 'RGB',
    profileName: 'WEBP RGB без ICC (неявный sRGB)',
    verified: true,
    isWideGamut: false,
  };
}

/**
 * Inspects real binary header bytes of JPEG, PNG, or WEBP files to determine color space & ICC profile.
 */
export function inspectImageColorProfile(bytes: Uint8Array): ColorProfileInspection {
  if (!bytes || bytes.length < 16) {
    return {
      colorSpace: 'Неизвестно',
      profileName: 'Нет заголовка (декодировано в sRGB)',
      verified: false,
      isWideGamut: false,
    };
  }

  // JPEG: FF D8
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return inspectJpeg(bytes);
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return inspectPng(bytes);
  }
  // WEBP: RIFF....WEBP
  if (readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    return inspectWebp(bytes);
  }

  return {
    colorSpace: 'Неизвестно',
    profileName: 'Нераспознанный формат (декодировано в sRGB)',
    verified: false,
    isWideGamut: false,
  };
}

/**
 * Decodes the leading header bytes of a data: URL (without decoding multi-megabyte full bodies)
 * so JPEG/PNG/WEBP ICC & SOF metadata can be inspected quickly in the browser.
 */
export function decodeDataUrlHeaderBytes(dataUrl: string, maxBytes = 65_536): Uint8Array | null {
  const comma = dataUrl.indexOf(',');
  if (comma === -1 || !dataUrl.slice(0, comma).includes(';base64')) return null;
  const maxB64Chars = Math.ceil(maxBytes / 3) * 4;
  const slice = dataUrl
    .slice(comma + 1, comma + 1 + maxB64Chars)
    .replace(/\s+/g, '');
  const alignedLen = slice.length - (slice.length % 4);
  if (alignedLen < 16) return null;
  try {
    const bin = atob(slice.slice(0, alignedLen));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
