// @ts-check

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * @param {number} value
 * @param {number} radix 2 to 62
 */
function encodeBase(value, radix) {
  if (value === 0) return "0";

  let encoded = "";

  for (let rest = value; rest > 0; rest = Math.floor(rest / radix)) {
    encoded = DIGITS[rest % radix] + encoded;
  }

  return encoded;
}

/**
 * What a JavaScript string literal means, for the escapes a packer produces.
 * The page's own unpacker works on the evaluated string, so words glued to an
 * escape (`\\nvar`) only separate after this.
 * @param {string} text The text between the quotes.
 */
function unescapeLiteral(text) {
  return text.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[\s\S])/g,
    (_, escape) => {
      switch (escape[0]) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "b":
          return "\b";
        case "f":
          return "\f";
        case "v":
          return "\v";
        case "0":
          return "\0";
        case "x":
        case "u":
          return escape.length > 1
            ? String.fromCharCode(parseInt(escape.slice(1), 16))
            : escape;
        case "\n":
        case "\r":
        case "\u2028":
        case "\u2029":
          return "";
        default:
          return escape;
      }
    },
  );
}

/**
 * Undoes the common Dean Edwards packer call:
 * `}('payload', radix, count, 'word|list'.split('|'), ...)`.
 * @param {string} script
 * @returns {string[]}
 */
export function unpackPacked(script) {
  const patterns = [
    /\}\s*\(\s*'(.*?)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'(.*?)'\s*\.split\(\s*'\|'\s*\)/gs,
    /\}\s*\(\s*"(.*?)"\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*"(.*?)"\s*\.split\(\s*"\|"\s*\)/gs,
  ];
  /** @type {string[]} */
  const unpacked = [];

  for (const pattern of patterns) {
    for (const match of script.matchAll(pattern)) {
      const radix = Number(match[2]);
      const count = Number(match[3]);

      if (!(radix >= 2 && radix <= 62) || count > 100_000) continue;

      const words = unescapeLiteral(match[4]).split("|");
      // A Map: a word like "constructor" must not hit Object.prototype.
      const dictionary = new Map();

      for (let index = 0; index < count; index++) {
        if (words[index]) dictionary.set(encodeBase(index, radix), words[index]);
      }

      unpacked.push(
        unescapeLiteral(match[1]).replace(
          /\b[0-9A-Za-z]+\b/g,
          (token) => dictionary.get(token) ?? token,
        ),
      );
    }
  }

  return unpacked;
}
