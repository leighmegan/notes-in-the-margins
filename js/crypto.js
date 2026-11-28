// Encryption helpers. AES-256-GCM for data, PBKDF2-SHA256 for the passphrase,
// optional WebAuthn PRF (Face ID) to unlock without typing the passphrase.
const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = crypto.subtle;

export const b64 = {
  from: (buf) => {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  },
  to: (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)),
};

export const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

export async function newMasterKey() {
  return subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function passphraseKey(passphrase, salt, iterations) {
  const base = await subtle.importKey('raw', enc.encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function prfKey(prfOutput, salt) {
  const base = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('margins-prf-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// Wrap = encrypt the raw master key with a key-encryption key.
export async function wrapMaster(master, kek) {
  const raw = await subtle.exportKey('raw', master);
  return encryptBytes(kek, raw);
}

export async function unwrapMaster(wrapped, kek) {
  const raw = await decryptBytes(kek, wrapped); // throws on wrong key
  return subtle.importKey('raw', raw, { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
}

export async function encryptBytes(key, bytes) {
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { iv: b64.from(iv), ct: b64.from(ct) };
}

export async function decryptBytes(key, { iv, ct }) {
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: b64.to(iv) }, key, b64.to(ct)));
}

export async function encryptJSON(key, obj) {
  return encryptBytes(key, enc.encode(JSON.stringify(obj)));
}

export async function decryptJSON(key, box) {
  return JSON.parse(dec.decode(await decryptBytes(key, box)));
}

// Short PIN for the privacy cover: stored as a salted slow hash, never as the PIN.
export async function hashPin(pin, saltB64) {
  const salt = saltB64 ? b64.to(saltB64) : randomBytes(16);
  const base = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, base, 256);
  return { salt: b64.from(salt), hash: b64.from(bits) };
}

// ---------- Face ID / Windows passkey (WebAuthn PRF) ----------
export const passkeySupported = () => !!(window.PublicKeyCredential && navigator.credentials);

export async function createPasskey(appName) {
  const prfSalt = randomBytes(32);
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: randomBytes(32),
      rp: { name: appName },
      user: { id: randomBytes(16), name: 'journal', displayName: appName },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      extensions: { prf: { eval: { first: prfSalt } } },
      timeout: 60000,
    },
  });
  const ext = cred.getClientExtensionResults?.() || {};
  return { id: b64.from(cred.rawId), prfSalt: b64.from(prfSalt), prfEnabled: !!ext.prf?.enabled, first: ext.prf?.results?.first };
}

export async function getPasskeyPrf(credId, prfSaltB64, { prf = true } = {}) {
  const publicKey = {
    challenge: randomBytes(32),
    allowCredentials: [{ type: 'public-key', id: b64.to(credId) }],
    userVerification: 'required',
    timeout: 60000,
  };
  // The cover only needs "is this you?"; skip the key request there, since some passkey apps reject it.
  if (prf) publicKey.extensions = { prf: { eval: { first: b64.to(prfSaltB64) } } };
  const assertion = await navigator.credentials.get({ publicKey });
  const ext = assertion.getClientExtensionResults?.() || {};
  return ext.prf?.results?.first || null;
}
