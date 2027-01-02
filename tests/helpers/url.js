// Node-only stand-in for KyouNime's Url host global.
globalThis.Url = {
  parse(url, base) {
    return new URL(url, base);
  },
};
