const DANGEROUS_ELEMENTS = [
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'link',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'handler',
  'listener',
  'animate',
  'set',
  'animatemotion',
  'animatetransform',
  'audio',
  'video',
] as const;

const DANGEROUS_ELEMENT_SET = new Set<string>(DANGEROUS_ELEMENTS);

const DANGEROUS_URL_RE = /(?:javascript|vbscript|data|file|http|https)\s*:|\/\//i;
const SAFE_FRAGMENT_REF_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const DANGEROUS_STYLE_RE = /(?:expression\s*\(|javascript\s*:|vbscript\s*:|@import|behavior\s*:|-moz-binding|url\s*\(\s*['"]?(?!#))/i;

function sanitizeAttrValue(nameLower: string, value: string): string | null {
  if (nameLower.startsWith('on')) return null;
  if (nameLower === 'srcdoc' || nameLower === 'formaction' || nameLower === 'src' || nameLower === 'action') {
    return null;
  }
  const trimmed = value.trim();
  if (nameLower === 'href' || nameLower === 'xlink:href') {
    return SAFE_FRAGMENT_REF_RE.test(trimmed) ? trimmed : null;
  }
  if (nameLower === 'style') {
    if (DANGEROUS_STYLE_RE.test(trimmed)) return null;
    return trimmed;
  }
  if (DANGEROUS_URL_RE.test(trimmed)) {
    // Allow standard XML namespace declarations only on xmlns* attributes.
    if (nameLower === 'xmlns' || nameLower.startsWith('xmlns:')) {
      if (
        trimmed === 'http://www.w3.org/2000/svg' ||
        trimmed === 'http://www.w3.org/1999/xlink'
      ) {
        return trimmed;
      }
      return null;
    }
    return null;
  }
  return value;
}

function sanitizeSvgStringFallback(raw: string): string | null {
  let cleaned = raw
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  const startIdx = cleaned.search(/<svg\b/i);
  const endIdx = cleaned.toLowerCase().lastIndexOf('</svg>');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    return null;
  }
  cleaned = cleaned.slice(startIdx, endIdx + 6);

  // Strip dangerous paired elements and self-closing dangerous elements.
  for (const tag of DANGEROUS_ELEMENTS) {
    const pairedRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
    const singleRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    cleaned = cleaned.replace(pairedRe, '').replace(singleRe, '');
  }

  // Filter every attribute on remaining tags.
  cleaned = cleaned.replace(/<([A-Za-z][A-Za-z0-9:_-]*)(\s[^<>]*?)?(\/?)>/g, (full, tagName: string, attrsRaw: string | undefined, selfClose: string) => {
    const tagLower = tagName.toLowerCase();
    if (DANGEROUS_ELEMENT_SET.has(tagLower)) return '';
    if (!attrsRaw) return full;

    const keptAttrs: string[] = [];
    const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(attrsRaw)) !== null) {
      const attrName = m[1] ?? '';
      const attrVal = m[2] ?? m[3] ?? m[4] ?? '';
      const safeVal = sanitizeAttrValue(attrName.toLowerCase(), attrVal);
      if (safeVal === null) continue;
      const escaped = safeVal.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      keptAttrs.push(`${attrName}="${escaped}"`);
    }

    const attrPart = keptAttrs.length > 0 ? ` ${keptAttrs.join(' ')}` : '';
    return `<${tagName}${attrPart}${selfClose}>`;
  });

  if (!/^<svg\b/i.test(cleaned) || !/<\/svg>$/i.test(cleaned)) {
    return null;
  }

  if (!/\bxmlns\s*=/i.test(cleaned.slice(0, cleaned.indexOf('>') + 1))) {
    cleaned = cleaned.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  return cleaned;
}

/**
 * Strictly sanitize SVG markup before inline rendering.
 * Strips scripts, foreignObject, event handlers, external URLs, and javascript: URIs.
 * Uses DOMParser when available in browser, reinforced by the deterministic text sanitizer.
 */
export function sanitizeSvg(raw: string): string | null {
  if (!raw || raw.length > 512_000) return null;
  const preCleaned = sanitizeSvgStringFallback(raw);
  if (!preCleaned) return null;

  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') {
    return preCleaned;
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(preCleaned, 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
      return null;
    }

    const walk = (el: Element) => {
      const children = Array.from(el.children);
      for (const child of children) {
        if (DANGEROUS_ELEMENT_SET.has(child.tagName.toLowerCase())) {
          child.remove();
        } else {
          walk(child);
        }
      }
      for (const attr of Array.from(el.attributes)) {
        const safeVal = sanitizeAttrValue(attr.name.toLowerCase(), attr.value);
        if (safeVal === null) {
          el.removeAttribute(attr.name);
        } else if (safeVal !== attr.value) {
          el.setAttribute(attr.name, safeVal);
        }
      }
    };

    walk(root);
    if (!root.getAttribute('xmlns')) {
      root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }
    return new XMLSerializer().serializeToString(root);
  } catch {
    return null;
  }
}
