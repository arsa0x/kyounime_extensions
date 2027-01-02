const keyChars = ["𝕊", "𝔼", "𝕮", "𝚁", "𝔼", "𝚃", "𝓚", "𝓔", "𝓨", "𝟙", "𝟚", "𝟛"];

const saltChars = ["🔐", "🗝️", "🔑", "🚪", "🛡️", "⚡"];

function charsToHex(chars) {
  return chars.map((char) => char.codePointAt(0).toString(16)).join("");
}

function generateKey() {
  const day = Math.floor(Date.now() / 86400000);

  const hex = charsToHex(keyChars) + day.toString(16);

  return Buffer.from(hex.slice(0, 32).padEnd(32, "0"), "hex");
}

function generateIV(hostname) {
  const hostHex = Buffer.from(hostname, "utf8").toString("hex");

  const hex = charsToHex(saltChars) + hostHex;

  return Buffer.from(hex.slice(0, 32).padEnd(32, "0"), "hex");
}

export function encrypt(value, hostname) {
  const encrypted = Crypto.aes128CbcEncrypt(
    Bytes.fromUtf8(value),
    generateKey(),
    generateIV(hostname),
  );

  return Bytes.toHex(encrypted);
}

export function decrypt(value, hostname) {
  const decrypted = Crypto.aes128CbcDecrypt(
    Bytes.fromHex(value),
    generateKey(),
    generateIV(hostname),
  );

  return Bytes.toUtf8(decrypted);
}
