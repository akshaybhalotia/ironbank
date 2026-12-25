// The checks of the app lock. They use only WebCrypto. Thus they run the same
// in the Node unit tests.
// - The hash of the PIN.
// - The answer of a passkey (face or fingerprint). The check uses the public
//   key that the app kept at the set-up of the app lock.
/**
 * Encode bytes as base64.
 *
 * @param b - The bytes.
 * @returns The base64 text.
 */
export const b64 = (b: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(b)));
/**
 * Decode base64 text to bytes.
 *
 * @param s - The base64 text.
 * @returns The bytes.
 */
export const unb64 = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s), c => c.charCodeAt(0));
/**
 * Encode bytes as base64url, without the `=` characters at the end.
 *
 * @param b - The bytes.
 * @returns The base64url text.
 */
export const b64url = (b: Uint8Array): string =>
  b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Calculate the hash of a PIN with PBKDF2, 200,000 rounds.
 *
 * The PIN is for a screen lock, not a key to anything.
 *
 * @param pin - The PIN.
 * @param salt - The salt.
 * @returns The hash, as base64.
 */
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

/**
 * Change an ECDSA signature from ASN.1 DER to the raw 64-byte r‖s.
 *
 * WebAuthn signs in ASN.1 DER. WebCrypto uses the raw 64-byte r‖s.
 *
 * @param der - The signature, in ASN.1 DER.
 * @returns The signature as r‖s, 64 bytes.
 */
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

/**
 * Examine the answer of a passkey.
 *
 * The answer is good if all these conditions are true:
 * - It is for a "get", with the challenge that the app made immediately before.
 * - The authenticator verified the person (face, fingerprint or device PIN).
 * - The signature over authenticatorData and the hash of clientDataJSON is
 *   correct.
 *
 * @param r - The answer of the passkey.
 * @param challenge - The challenge that the app made for this answer.
 * @param publicKey - The public key of the passkey, as base64 (SPKI).
 * @returns True if the answer is good. False if not, or if clientDataJSON is
 *   not JSON.
 */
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
