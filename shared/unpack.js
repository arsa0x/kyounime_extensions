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
