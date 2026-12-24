// A Dean Edwards style packer, only for building test pages: it produces the
// same `eval(function(p,a,c,k,e,d){...}('payload',radix,count,'a|b'.split('|'),0,{}))`
// shape that Vidhide pages use, so the resolver's unpacking can be checked
// against the page's own unpacking function.

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

const UNPACKER =
  "function(p,a,c,k,e,d){e=function(c){return(c<a?'':e(parseInt(c/a)))+((c=c%a)>35?String.fromCharCode(c+29):c.toString(36))};" +
  "if(!''.replace(/^/,String)){while(c--){d[e(c)]=k[c]||e(c)}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};" +
  "while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}";

function encode(value, radix) {
  if (value === 0) return "0";
  let out = "";
  for (let rest = value; rest > 0; rest = Math.floor(rest / radix)) out = DIGITS[rest % radix] + out;
  return out;
}

/**
 * @param {string} source JavaScript to hide.
 * @param {number} radix 2 to 62.
 */
export function pack(source, radix = 36) {
  const counts = new Map();
  for (const word of source.match(/\b\w+\b/g) ?? []) counts.set(word, (counts.get(word) ?? 0) + 1);

  const words = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const codes = new Map(words.map((word, index) => [word, encode(index, radix)]));
  const payload = source
    .replace(/\b\w+\b/g, (word) => codes.get(word))
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n");

  return `eval(${UNPACKER}('${payload}',${radix},${words.length},'${words.join("|")}'.split('|'),0,{}))`;
}
