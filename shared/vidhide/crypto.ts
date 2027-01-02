const keyChars = ["𝕊", "𝔼", "𝕮", "𝚁", "𝔼", "𝚃", "𝓚", "𝓔", "𝓨", "𝟙", "𝟚", "𝟛"];

const saltChars = ["🔐", "🗝️", "🔑", "🚪", "🛡️", "⚡"];

function charsToHex(chars: string[]) {
  return chars.map((char) => char.codePointAt(0)!.toString(16)).join("");
}

function generateKey() {
  const day = Math.floor(Date.now() / 86400000);

  const hex = charsToHex(keyChars) + day.toString(16);

  return Bytes.fromHex(hex.slice(0, 32).padEnd(32, "0"));
}

function generateIV(hostname: string) {
  const hostHex = Bytes.toHex(Bytes.fromUtf8(hostname));

  const hex = charsToHex(saltChars) + hostHex;

  return Bytes.fromHex(hex.slice(0, 32).padEnd(32, "0"));
}

export function encrypt(value: string, hostname: string) {
  const encrypted = Crypto.aes128CbcEncrypt(
    Bytes.fromUtf8(value),
    generateKey(),
    generateIV(hostname),
  );

  return Bytes.toHex(encrypted);
}

export function decrypt(value: string, hostname: string) {
  const decrypted = Crypto.aes128CbcDecrypt(
    Bytes.fromHex(value),
    generateKey(),
    generateIV(hostname),
  );

  return Bytes.toUtf8(decrypted);
}
