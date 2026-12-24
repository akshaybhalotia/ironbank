// The app lock's checks, with WebCrypto only, so they run the same in Node's unit tests: the PIN's hash, and a
// face-or-fingerprint passkey's answer, checked against the public key kept when the lock was set up.
export const b64 = (b: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(b)));
export const unb64 = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const b64url = (b: Uint8Array) =>
  b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// PBKDF2, 200,000 rounds: a screen lock's PIN, not a key to anything.
export async function pinHash(
  pin: string,
  salt: Uint8Array<ArrayBuffer>
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  return b64(
    await crypto.subtle.deriveBits(
      {name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 200_000},
      key,
      256
    )
  );
}

// WebAuthn signs in ASN.1 DER; WebCrypto takes the raw 64-byte r‖s.
export function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(64);
  let i = 2;
  for (const at of [0, 32]) {
    const len = der[i + 1];
    const n = der.slice(i + 2, i + 2 + len);
    const trimmed = n[0] === 0 ? n.slice(1) : n;
    out.set(trimmed, at + 32 - trimmed.length);
    i += 2 + len;
  }
  return out;
}

export type Assertion = {
  clientDataJSON: ArrayBuffer;
  authenticatorData: ArrayBuffer;
  signature: ArrayBuffer;
};

// A passkey's answer is good when: it's for a "get", with the challenge just made; the person was verified (face,
// fingerprint or device PIN); and the signature, over authenticatorData and the hash of clientDataJSON, checks out.
export async function assertionOk(
  r: Assertion,
  challenge: Uint8Array,
  publicKey: string
): Promise<boolean> {
  let client: {type?: string; challenge?: string};
  try {
    client = JSON.parse(new TextDecoder().decode(r.clientDataJSON));
  } catch {
    return false;
  }
  const flags = new Uint8Array(r.authenticatorData)[32];
  if (
    client.type !== 'webauthn.get' ||
    client.challenge !== b64url(challenge) ||
    !(flags & 0x04)
  )
    return false;
  const key = await crypto.subtle.importKey(
    'spki',
    unb64(publicKey),
    {name: 'ECDSA', namedCurve: 'P-256'},
    false,
    ['verify']
  );
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', r.clientDataJSON)
  );
  const signed = new Uint8Array([
    ...new Uint8Array(r.authenticatorData),
    ...hash,
  ]);
  return crypto.subtle.verify(
    {name: 'ECDSA', hash: 'SHA-256'},
    key,
    derToRaw(new Uint8Array(r.signature)),
    signed
  );
}
