/**
 * Shared strict SVG sanitizer used both on the Express backend (before returning
 * AI-generated svgOverlay) and on the browser client (before encoding as data:image/svg+xml).
 *
 * Uses DOMParser + XMLSerializer in the browser and a strict character-by-character XML
 * tokenizer/tree builder in Node.js — enforcing an explicit allowlist of geometry tags
 * and safe attributes (zero regex tag-stripping).
 */

const MAX_SVG_LENGTH = 60_000;
const MAX_NODE_COUNT = 1200;

/** Strict allowlist of pure vector geometry & paint server elements (lowercase lookup -> canonical SVG tag) */
const ALLOWED_TAGS = new Map<string, string>([
  ['svg', 'svg'],
  ['g', 'g'],
  ['defs', 'defs'],
  ['lineargradient', 'linearGradient'],
  ['radialgradient', 'radialGradient'],
  ['stop', 'stop'],
  ['clippath', 'clipPath'],
  ['mask', 'mask'],
  ['pattern', 'pattern'],
  ['filter', 'filter'],
  ['fegaussianblur', 'feGaussianBlur'],
  ['fecolormatrix', 'feColorMatrix'],
  ['feblend', 'feBlend'],
  ['fecomposite', 'feComposite'],
  ['feoffset', 'feOffset'],
  ['feflood', 'feFlood'],
  ['femerge', 'feMerge'],
  ['femergenode', 'feMergeNode'],
  ['feturbulence', 'feTurbulence'],
  ['fedisplacementmap', 'feDisplacementMap'],
  ['path', 'path'],
  ['circle', 'circle'],
  ['ellipse', 'ellipse'],
  ['rect', 'rect'],
  ['polygon', 'polygon'],
  ['polyline', 'polyline'],
  ['line', 'line'],
  ['use', 'use'],
  ['symbol', 'symbol'],
]);

/** Elements whose entire subtree must always be dropped immediately */
const DROP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'text',
  'tspan',
  'textpath',
  'title',
  'desc',
  'metadata',
  'image',
  'feimage',
  'audio',
  'video',
  'canvas',
  'link',
  'meta',
  'a',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'switch',
]);

/** Strict allowlist of safe SVG presentation & geometry attributes (lowercase -> canonical) */
const ALLOWED_ATTRS = new Map<string, string>([
  ['xmlns', 'xmlns'],
  ['viewbox', 'viewBox'],
  ['width', 'width'],
  ['height', 'height'],
  ['preserveaspectratio', 'preserveAspectRatio'],
  ['id', 'id'],
  ['fill', 'fill'],
  ['fill-opacity', 'fill-opacity'],
  ['fill-rule', 'fill-rule'],
  ['stroke', 'stroke'],
  ['stroke-width', 'stroke-width'],
  ['stroke-linecap', 'stroke-linecap'],
  ['stroke-linejoin', 'stroke-linejoin'],
  ['stroke-miterlimit', 'stroke-miterlimit'],
  ['stroke-dasharray', 'stroke-dasharray'],
  ['stroke-dashoffset', 'stroke-dashoffset'],
  ['stroke-opacity', 'stroke-opacity'],
  ['opacity', 'opacity'],
  ['transform', 'transform'],
  ['d', 'd'],
  ['cx', 'cx'],
  ['cy', 'cy'],
  ['r', 'r'],
  ['rx', 'rx'],
  ['ry', 'ry'],
  ['x', 'x'],
  ['y', 'y'],
  ['x1', 'x1'],
  ['y1', 'y1'],
  ['x2', 'x2'],
  ['y2', 'y2'],
  ['fx', 'fx'],
  ['fy', 'fy'],
  ['points', 'points'],
  ['offset', 'offset'],
  ['stop-color', 'stop-color'],
  ['stop-opacity', 'stop-opacity'],
  ['gradientunits', 'gradientUnits'],
  ['gradienttransform', 'gradientTransform'],
  ['spreadmethod', 'spreadMethod'],
  ['patternunits', 'patternUnits'],
  ['patterntransform', 'patternTransform'],
  ['clip-path', 'clip-path'],
  ['clip-rule', 'clip-rule'],
  ['clippathunits', 'clipPathUnits'],
  ['mask', 'mask'],
  ['maskunits', 'maskUnits'],
  ['filter', 'filter'],
  ['filterunits', 'filterUnits'],
  ['stddeviation', 'stdDeviation'],
  ['result', 'result'],
  ['in', 'in'],
  ['in2', 'in2'],
  ['mode', 'mode'],
  ['operator', 'operator'],
  ['k1', 'k1'],
  ['k2', 'k2'],
  ['k3', 'k3'],
  ['k4', 'k4'],
  ['values', 'values'],
  ['type', 'type'],
  ['dx', 'dx'],
  ['dy', 'dy'],
  ['flood-color', 'flood-color'],
  ['flood-opacity', 'flood-opacity'],
  ['basefrequency', 'baseFrequency'],
  ['numoctaves', 'numOctaves'],
  ['seed', 'seed'],
  ['scale', 'scale'],
  ['xchannelselector', 'xChannelSelector'],
  ['ychannelselector', 'yChannelSelector'],
  ['mix-blend-mode', 'mix-blend-mode'],
  ['color-interpolation-filters', 'color-interpolation-filters'],
  ['href', 'href'],
  ['xlink:href', 'href'],
]);

const INTERNAL_REF_RE = /^#[A-Za-z_][A-Za-z0-9_-]{0,80}$/;
const SAFE_ID_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,80}$/;
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file|http|https)\s*:/i;

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeBasicXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#([0-9]+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 32 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function sanitizeAttribute(
  tagCanonical: string,
  rawName: string,
  rawValue: string
): [string, string] | null {
  const lower = rawName.trim().toLowerCase();
  if (!lower || lower.startsWith('on') || lower === 'style') return null;

  const canonical = ALLOWED_ATTRS.get(lower);
  if (!canonical) return null;

  const decoded = decodeBasicXmlEntities(rawValue).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!decoded || decoded.length > 16_000) return null;

  // Namespace attribute strictly locked to SVG on root <svg>
  if (canonical === 'xmlns') {
    if (tagCanonical !== 'svg') return null;
    return ['xmlns', 'http://www.w3.org/2000/svg'];
  }

  // Only allow safe local fragment #id references in href/xlink:href
  if (canonical === 'href') {
    if (tagCanonical !== 'use' && tagCanonical !== 'linearGradient' && tagCanonical !== 'radialGradient') {
      return null;
    }
    return INTERNAL_REF_RE.test(decoded) ? ['href', decoded] : null;
  }

  if (canonical === 'id') {
    return SAFE_ID_RE.test(decoded) ? ['id', decoded] : null;
  }

  if (canonical === 'viewBox') {
    return /^-?\d+(?:\.\d+)?(?:\s+|,)-?\d+(?:\.\d+)?(?:\s+|,)\d+(?:\.\d+)?(?:\s+|,)\d+(?:\.\d+)?$/.test(
      decoded
    )
      ? ['viewBox', decoded.replace(/,/g, ' ')]
      : null;
  }

  // Block any dangerous URL/protocol schemes or CSS expression()
  if (
    DANGEROUS_SCHEME_RE.test(decoded) ||
    /expression\s*\(/i.test(decoded) ||
    /@import\b/i.test(decoded) ||
    /\/\//.test(decoded)
  ) {
    return null;
  }

  // Restrict url(...) to strictly internal #fragment ids
  if (/url\s*\(/i.test(decoded)) {
    const cleaned = decoded.replace(
      /url\s*\(\s*(['"]?)\s*([^)'"]+?)\s*\1\s*\)/gi,
      (_m, _q, target: string) => (INTERNAL_REF_RE.test(target.trim()) ? `url(${target.trim()})` : 'none')
    );
    if (/url\s*\((?!#[A-Za-z_][A-Za-z0-9_-]*\))/i.test(cleaned)) {
      return null;
    }
    return [canonical, cleaned];
  }

  // Keep path/transform/color values clean of angle brackets or backticks
  if (/[<>`]/.test(decoded)) return null;

  return [canonical, decoded];
}

interface ParsedSvgNode {
  tag: string; // canonical
  attrs: Map<string, string>;
  children: ParsedSvgNode[];
}

function serializeSvgTree(node: ParsedSvgNode, counter: { count: number }): string {
  if (counter.count >= MAX_NODE_COUNT) return '';
  counter.count++;

  // Drop <use> elements that lost their required local #href reference or reference themselves
  if (node.tag === 'use') {
    const href = node.attrs.get('href');
    const id = node.attrs.get('id');
    if (!href || (id && href === `#${id}`)) {
      return '';
    }
  }

  let out = `<${node.tag}`;
  for (const [k, v] of node.attrs.entries()) {
    out += ` ${k}="${escapeXmlAttr(v)}"`;
  }
  if (node.children.length === 0) {
    return `${out}/>`;
  }
  out += '>';
  for (const child of node.children) {
    out += serializeSvgTree(child, counter);
  }
  return `${out}</${node.tag}>`;
}

function sanitizeWithBrowserDomParser(svgFragment: string): ParsedSvgNode | null {
  if (typeof DOMParser === 'undefined') return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgFragment, 'image/svg+xml');
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return null;
    }
    const root = doc.documentElement;
    if (!root || root.localName.toLowerCase() !== 'svg') return null;

    let nodeCount = 0;
    const walk = (el: Element): ParsedSvgNode | null => {
      if (nodeCount >= MAX_NODE_COUNT) return null;
      const lowerTag = (el.localName || el.tagName).toLowerCase();
      if (DROP_SUBTREE_TAGS.has(lowerTag)) return null;
      const canonical = ALLOWED_TAGS.get(lowerTag);
      if (!canonical) return null;
      nodeCount++;

      const attrs = new Map<string, string>();
      for (const attr of Array.from(el.attributes)) {
        const sanitized = sanitizeAttribute(canonical, attr.name, attr.value);
        if (sanitized) attrs.set(sanitized[0], sanitized[1]);
      }

      const children: ParsedSvgNode[] = [];
      for (const child of Array.from(el.children)) {
        const cleanChild = walk(child);
        if (cleanChild) children.push(cleanChild);
      }

      if (canonical === 'use' && !attrs.has('href')) return null;
      return { tag: canonical, attrs, children };
    };

    return walk(root);
  } catch {
    return null;
  }
}

/**
 * Character-by-character XML state-machine parser for server-side Node.js (and malformed SVG fallback).
 * Builds a strict whitelisted node tree without regex tag replacement.
 */
function parseAndWhitelistXml(input: string): ParsedSvgNode | null {
  const len = input.length;
  let i = 0;
  let root: ParsedSvgNode | null = null;
  const stack: Array<{ rawLower: string; node: ParsedSvgNode | null; dropSubtree: boolean }> = [];
  let nodeCount = 0;

  const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  const isNameChar = (ch: string) => /[A-Za-z0-9_:\-.]/.test(ch);

  while (i < len && nodeCount < MAX_NODE_COUNT) {
    const lt = input.indexOf('<', i);
    if (lt === -1) break;
    i = lt + 1;
    if (i >= len) break;

    // Skip comments <!-- ... -->
    if (input.startsWith('!--', i)) {
      const end = input.indexOf('-->', i + 3);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // Skip CDATA <![CDATA[ ... ]]>
    if (input.startsWith('![CDATA[', i)) {
      const end = input.indexOf(']]>', i + 8);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // Skip processing instructions <? ... ?>
    if (input[i] === '?') {
      const end = input.indexOf('?>', i + 1);
      i = end === -1 ? len : end + 2;
      continue;
    }
    // Skip DOCTYPE / ENTITY declarations <! ... >
    if (input[i] === '!') {
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        if (input[i] === '<') depth++;
        else if (input[i] === '>') depth--;
        i++;
      }
      continue;
    }

    // Closing tag </name>
    if (input[i] === '/') {
      i++;
      while (i < len && isWs(input[i])) i++;
      const nameStart = i;
      while (i < len && isNameChar(input[i])) i++;
      const closeLower = input.slice(nameStart, i).toLowerCase().replace(/^.*:/, '');
      let scan = i;
      while (scan < len && input[scan] !== '>' && input[scan] !== '<') scan++;
      if (scan < len && input[scan] === '<') {
        // Malformed closing tag (e.g. "</scr</script>"): abort and parse the nested tag next
        i = scan;
        continue;
      }
      i = scan < len ? scan + 1 : len;

      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].rawLower === closeLower) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    // Opening tag <name ...>
    const nameStart = i;
    while (i < len && isNameChar(input[i])) i++;
    const rawTag = input.slice(nameStart, i);
    if (!rawTag) continue;
    const rawLower = rawTag.toLowerCase().replace(/^.*:/, '');

    const rawAttrs: Array<[string, string]> = [];
    let selfClosing = false;
    let abortedTag = false;

    while (i < len) {
      while (i < len && isWs(input[i])) i++;
      if (i >= len) break;
      const ch = input[i];
      if (ch === '>') {
        i++;
        break;
      }
      if (ch === '/' && input[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      if (ch === '<') {
        // Malformed nested angle bracket like <scr<script>ipt> — drop outer token safely
        abortedTag = true;
        break;
      }

      const attrStart = i;
      while (i < len && isNameChar(input[i])) i++;
      const attrName = input.slice(attrStart, i);
      if (!attrName) {
        i++;
        continue;
      }
      while (i < len && isWs(input[i])) i++;
      let attrValue = '';
      if (input[i] === '=') {
        i++;
        while (i < len && isWs(input[i])) i++;
        const quote = input[i];
        if (quote === '"' || quote === "'") {
          i++;
          const valStart = i;
          while (i < len && input[i] !== quote) i++;
          attrValue = input.slice(valStart, i);
          if (input[i] === quote) i++;
        } else {
          const valStart = i;
          while (i < len && !isWs(input[i]) && input[i] !== '>' && input[i] !== '<') i++;
          attrValue = input.slice(valStart, i);
        }
      }
      rawAttrs.push([attrName, attrValue]);
    }

    if (abortedTag) continue;

    const parentEntry = stack.length > 0 ? stack[stack.length - 1] : null;
    const dropping = Boolean(parentEntry?.dropSubtree) || DROP_SUBTREE_TAGS.has(rawLower);
    const canonical = dropping ? undefined : ALLOWED_TAGS.get(rawLower);

    if (!root) {
      if (canonical !== 'svg') {
        if (!selfClosing) stack.push({ rawLower, node: null, dropSubtree: true });
        continue;
      }
      const attrs = new Map<string, string>();
      for (const [k, v] of rawAttrs) {
        const clean = sanitizeAttribute('svg', k, v);
        if (clean) attrs.set(clean[0], clean[1]);
      }
      root = { tag: 'svg', attrs, children: [] };
      nodeCount++;
      if (!selfClosing) {
        stack.push({ rawLower: 'svg', node: root, dropSubtree: false });
      }
      continue;
    }

    if (!canonical || canonical === 'svg') {
      // Unknown tag or nested <svg> — drop subtree cleanly
      if (!selfClosing) {
        stack.push({ rawLower, node: null, dropSubtree: dropping || !canonical });
      }
      continue;
    }

    const attrs = new Map<string, string>();
    for (const [k, v] of rawAttrs) {
      const clean = sanitizeAttribute(canonical, k, v);
      if (clean) attrs.set(clean[0], clean[1]);
    }

    const node: ParsedSvgNode = { tag: canonical, attrs, children: [] };
    nodeCount++;
    const attachTarget = [...stack].reverse().find((s) => s.node !== null)?.node ?? null;
    if (attachTarget && !(canonical === 'use' && !attrs.has('href'))) {
      attachTarget.children.push(node);
    }

    if (!selfClosing) {
      stack.push({ rawLower, node, dropSubtree: false });
    }
  }

  return root;
}

/**
 * Sanitizes untrusted SVG markup into pure local vector geometry using DOMParser (browser)
 * or a strict state-machine XML tree builder (Node.js) with explicit tag/attribute allowlists.
 * Returns null if the input does not contain a valid <svg>...</svg> root.
 */
export function sanitizeSvgMarkup(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;

  const trimmed = raw.trim().slice(0, MAX_SVG_LENGTH * 2);
  const start = trimmed.search(/<svg\b/i);
  const closeIdx = trimmed.toLowerCase().lastIndexOf('</svg');
  if (start === -1 || closeIdx === -1 || closeIdx <= start) {
    return null;
  }
  const endGt = trimmed.indexOf('>', closeIdx);
  if (endGt === -1) return null;

  const fragment = trimmed.slice(start, endGt + 1);
  const tree = sanitizeWithBrowserDomParser(fragment) ?? parseAndWhitelistXml(fragment);
  if (!tree || tree.tag !== 'svg') return null;

  // Enforce safe standard namespace & viewBox on root
  tree.attrs.set('xmlns', 'http://www.w3.org/2000/svg');
  if (!tree.attrs.has('viewBox')) {
    tree.attrs.set('viewBox', '0 0 1000 1000');
  }

  const serialized = serializeSvgTree(tree, { count: 0 });
  if (!serialized || serialized.length > MAX_SVG_LENGTH) {
    return null;
  }

  return serialized;
}

/**
 * Encodes a sanitized SVG string as a safe data:image/svg+xml URL for <img src="...">
 * (never inject raw SVG via innerHTML or dangerouslySetInnerHTML).
 */
export function svgToDataUrl(raw: string | null | undefined): string | null {
  const safe = sanitizeSvgMarkup(raw);
  if (!safe) return null;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(safe)}`;
}
