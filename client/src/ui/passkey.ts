// The passkey prompts of the browser. They run on the page, because workers
// cannot run them.
// The options come from the server through the engine, as JSON, with the bytes
// in base64url. The results go back in the same way.
import {b64url} from './pin.ts';
import * as readers from '../check.ts';

/**
 * Decode base64url text to bytes.
 *
 * @param s - The base64url text.
 * @returns The bytes.
 */
const bytes = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c =>
    c.charCodeAt(0)
  );
/**
 * Encode bytes as base64url text.
 *
 * @param b - The bytes, or null.
 * @returns The base64url text, or null if there are no bytes.
 */
const text = (b: ArrayBuffer | null): string | null =>
  b ? b64url(new Uint8Array(b)) : null;

/**
 * Read a list of credentials from the server, with each ID as bytes.
 *
 * @param list - The list, if the server sent one.
 * @param what - The name of the list, for the error.
 * @returns The credentials, each with its ID decoded.
 * @throws Malformed if the list, a credential or an ID is not correct.
 */
const credentials = (list: unknown, what: string) =>
  readers
    .listOf(list ?? [], readers.rec, what)
    .map(c => ({...c, id: bytes(readers.str(c.id, 'id'))}));

/**
 * Tell if the options for a new passkey have the data that the browser needs.
 *
 * The browser needs to know who asks, for whom, and with which algorithms.
 *
 * @param o - The options, with the bytes decoded.
 * @returns True if the options can go to the browser.
 * @throws Malformed if a field that the browser needs is not correct.
 */
function isCreation(
  o: Record<string, unknown>
): o is Record<string, unknown> & PublicKeyCredentialCreationOptions {
  const rp = readers.rec(o.rp, 'rp');
  readers.str(rp.name, 'rp.name');
  const user = readers.rec(o.user, 'user');
  readers.bytes(user.id, 'user.id');
  readers.str(user.name, 'user.name');
  readers.str(user.displayName, 'user.displayName');
  readers.bytes(o.challenge, 'challenge');
  readers.listOf(o.pubKeyCredParams, readers.rec, 'pubKeyCredParams');
  return true;
}

/**
 * Tell if the options for a sign-in with a passkey have the challenge.
 *
 * The browser needs the challenge.
 *
 * @param o - The options, with the bytes decoded.
 * @returns True if the options can go to the browser.
 * @throws Malformed if the challenge is not bytes.
 */
function isRequest(
  o: Record<string, unknown>
): o is Record<string, unknown> & PublicKeyCredentialRequestOptions {
  readers.bytes(o.challenge, 'challenge');
  return true;
}

/**
 * Tell if this browser can use passkeys.
 *
 * @returns True if the browser has `PublicKeyCredential`.
 */
export const passkeysWork = (): boolean =>
  typeof PublicKeyCredential !== 'undefined';

/**
 * Make a new passkey with the browser prompt.
 *
 * @param options - The options for the new passkey from the server, with the
 *   bytes in base64url.
 * @returns The new credential, as JSON, with the bytes in base64url.
 * @throws Malformed if the options or the result of the browser are not
 *   correct.
 */
export async function makePasskey(
  options: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const user = readers.rec(options.user, 'user');
  const publicKey = {
    ...options,
    challenge: bytes(readers.str(options.challenge, 'challenge')),
    user: {...user, id: bytes(readers.str(user.id, 'user.id'))},
    excludeCredentials: credentials(
      options.excludeCredentials,
      'excludeCredentials'
    ),
  };
  if (!isCreation(publicKey)) throw new readers.Malformed('passkey options');
  const made = readers.elementOf(
    await navigator.credentials.create({publicKey}),
    PublicKeyCredential
  );
  const r = readers.elementOf(made.response, AuthenticatorAttestationResponse);
  return {
    id: made.id,
    rawId: text(made.rawId),
    type: made.type,
    clientExtensionResults: made.getClientExtensionResults(),
    response: {
      clientDataJSON: text(r.clientDataJSON),
      attestationObject: text(r.attestationObject),
      transports: r.getTransports?.() ?? [],
    },
  };
}

/**
 * Sign in with a passkey through the browser prompt.
 *
 * @param options - The options for the sign-in from the server, with the bytes
 *   in base64url.
 * @returns The answer of the passkey, as JSON, with the bytes in base64url.
 * @throws Malformed if the options or the result of the browser are not
 *   correct.
 */
export async function usePasskey(
  options: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const publicKey = {
    ...options,
    challenge: bytes(readers.str(options.challenge, 'challenge')),
    allowCredentials: credentials(options.allowCredentials, 'allowCredentials'),
  };
  if (!isRequest(publicKey)) throw new readers.Malformed('passkey options');
  const got = readers.elementOf(
    await navigator.credentials.get({publicKey}),
    PublicKeyCredential
  );
  const r = readers.elementOf(got.response, AuthenticatorAssertionResponse);
  return {
    id: got.id,
    rawId: text(got.rawId),
    type: got.type,
    clientExtensionResults: got.getClientExtensionResults(),
    response: {
      clientDataJSON: text(r.clientDataJSON),
      authenticatorData: text(r.authenticatorData),
      signature: text(r.signature),
      userHandle: text(r.userHandle),
    },
  };
}
