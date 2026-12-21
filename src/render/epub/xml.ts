/** Escapes text for XML element content. */
export function xmlText(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Escapes text for a double-quoted XML attribute. */
export function xmlAttr(value: string): string {
  return xmlText(value).replace(/"/g, "&quot;");
}

// XML 1.0 allows tab, newline, carriage return and everything from U+0020,
// except U+FFFE and U+FFFF.
/* eslint-disable no-control-regex -- matching control characters is the point */
const INVALID_XML_CHARS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

/* eslint-enable no-control-regex */

function stripInvalidXmlChars(value: string): string {
  return value.replace(INVALID_XML_CHARS, "");
}
