const SVG_ADDRESS = "http://www.w3.org/2000/svg";
const ELEMENTS = new Set(["svg", "title", "desc", "style", "defs", "g", "use", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text", "tspan", "linearGradient", "radialGradient", "stop", "clipPath"]);
const ELEMENTS_WITH_TEXT = new Set(["title", "desc", "style", "text", "tspan"]);
const ELEMENTS_WITH_ONLY_TEXT = new Set(["title", "desc", "style"]);
const PLAIN_ATTRIBUTES = new Set([
  ...["id", "class", "role", "viewBox", "preserveAspectRatio", "transform", "width", "height", "x", "y", "x1", "y1", "x2", "y2", "dx", "dy", "cx", "cy", "r", "rx", "ry", "d", "points"],
  ...["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "opacity", "color", "clip-path", "shape-rendering"],
  ...["font-family", "font-size", "font-weight", "text-anchor", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform"],
]);
const FUNCTIONS = new Set(["rgb", "rgba", "hsl", "hsla", "matrix", "translate", "scale", "rotate", "skewX", "skewY"]);

const XML_DECLARATION = /^<\?xml[ \t\r\n]+version=["']1\.0["'](?:[ \t\r\n]+encoding=["'][Uu][Tt][Ff]-8["'])?(?:[ \t\r\n]+standalone=["'](?:yes|no)["'])?[ \t\r\n]*\?>/;
const FORBIDDEN_CHARACTER = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;
const TEXT = /[^<]*/y;
const TAG_START = /<(\/?)([^ \t\r\n<>/="'&]+)/y;
const ATTRIBUTE = /[ \t\r\n]+([^ \t\r\n<>/="'&]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<]*)"|'([^'<]*)')/y;
const TAG_END = /[ \t\r\n]*(\/?)>/y;
const ONLY_SPACE = /^[ \t\r\n]*$/;
const UNNAMED_AMPERSAND = /&(?!(?:amp|lt|gt|quot|apos);)/;
const INSIDE_ADDRESS = /^#[A-Za-z0-9_-]+$/;
const PLAIN_VALUE = /^[A-Za-z0-9_ \t\r\n#.,%()+-]*$/;
const PLAIN_STYLE = /^[A-Za-z0-9 \t\r\n#.,:;%(){}-]*$/;
const COLOUR_SCHEME_RULE = /@media \(prefers-color-scheme: (?:light|dark)\)/g;
const INSIDE_URL = /\burl\(#[A-Za-z0-9_-]+\)/g;
const FUNCTION_CALL = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]+)\(/g;
const REFUSED_MARKUP = [
  ["<!DOCTYPE", "a DOCTYPE"],
  ["<![CDATA[", "a CDATA section"],
  ["<!--", "a comment"],
  ["<!", "a declaration"],
  ["<?", "a processing instruction"],
];

class SvgRefusal extends Error {}

const refuse = (reason) => {
  throw new SvgRefusal(reason);
};

const quoted = (name) => JSON.stringify(name).replace(/[^ -~]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);

function decoded(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return refuse("that is not UTF-8 text");
  }
}

function matcherOf(text, start) {
  let at = start;
  return {
    isAtEnd: () => at === text.length,
    startsWith: (words) => text.startsWith(words, at),
    take: (pattern) => {
      pattern.lastIndex = at;
      const found = pattern.exec(text);
      if (found) at = pattern.lastIndex;
      return found;
    },
  };
}

function checkFunctions(value, place) {
  for (const [, name] of value.replace(INSIDE_URL, " ").matchAll(FUNCTION_CALL)) if (!FUNCTIONS.has(name)) refuse(`with ${quoted(`${name}(`)} in ${place}, which is not on the list`);
}

function checkStyle(style, place) {
  if (!PLAIN_STYLE.test(style)) refuse(`with a character in ${place} that is not allowed there`);
  checkFunctions(style, place);
}

function checkAttribute(name, value) {
  const place = `the attribute ${quoted(name)}`;
  if (name === "xmlns") {
    if (value !== SVG_ADDRESS) refuse(`with ${place} for something other than SVG`);
  } else if (name === "href") {
    if (!INSIDE_ADDRESS.test(value)) refuse("with a link to something other than a part of itself");
  } else if (name === "style") {
    checkStyle(value, place);
  } else {
    if (!PLAIN_ATTRIBUTES.has(name)) refuse(`with ${place}, which is not on the list`);
    if (!PLAIN_VALUE.test(value)) refuse(`with a character in ${place} that is not allowed there`);
    checkFunctions(value, place);
  }
}

function checkText(text, parent) {
  if (parent === "style") {
    checkStyle(text.replace(COLOUR_SCHEME_RULE, " "), "a style element");
    return;
  }
  if (!ELEMENTS_WITH_TEXT.has(parent) && !ONLY_SPACE.test(text)) refuse("with text outside a text element");
  if (UNNAMED_AMPERSAND.test(text)) refuse("with an entity or a character number");
  if (text.includes("]]>")) refuse("that is not well formed");
}

function readAttributes(matcher) {
  const names = new Set();
  for (let found = matcher.take(ATTRIBUTE); found; found = matcher.take(ATTRIBUTE)) {
    const [, name, inDoubleQuotes, inSingleQuotes] = found;
    if (names.has(name)) refuse(`with the attribute ${quoted(name)} twice in one element`);
    names.add(name);
    checkAttribute(name, inDoubleQuotes ?? inSingleQuotes);
  }
  return names;
}

function readTag(matcher, open) {
  const refused = REFUSED_MARKUP.find(([start]) => matcher.startsWith(start));
  if (refused) refuse(`with ${refused[1]}`);
  const [, closing, name] = matcher.take(TAG_START) ?? refuse("that is not well formed");
  if (!open.length && name !== "svg") refuse("that does not start with an svg element");
  if (!ELEMENTS.has(name)) refuse(`with the element ${quoted(name)}, which is not on the list`);
  const attributes = readAttributes(matcher);
  const [, selfClosing] = matcher.take(TAG_END) ?? refuse("that is not well formed");
  if (closing) {
    if (selfClosing || attributes.size || open.pop() !== name) refuse("that is not well formed");
    return;
  }
  if (ELEMENTS_WITH_ONLY_TEXT.has(open.at(-1))) refuse(`with an element inside a ${open.at(-1)} element`);
  if (!selfClosing) open.push(name);
}

function checkDocument(text) {
  if (FORBIDDEN_CHARACTER.test(text)) refuse("with a control character");
  const declaration = XML_DECLARATION.exec(text)?.[0] ?? "";
  if (!declaration && /^<\?xml[ \t\r\n]/i.test(text)) refuse("with an XML declaration for something other than version 1.0 in UTF-8");
  const matcher = matcherOf(text, declaration.length);
  const open = [];
  checkText(matcher.take(TEXT)[0], undefined);
  do {
    readTag(matcher, open);
    checkText(matcher.take(TEXT)[0], open.at(-1));
  } while (open.length);
  if (!matcher.isAtEnd()) refuse("with something after its end");
}

export function svgFault(bytes) {
  try {
    checkDocument(decoded(bytes));
    return undefined;
  } catch (e) {
    if (e instanceof SvgRefusal) return `it is an SVG ${e.message}`;
    throw e;
  }
}
