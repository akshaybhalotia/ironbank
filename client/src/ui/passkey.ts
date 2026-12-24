// The browser's passkey prompts, on the page (workers can't run them). Options come from the server through the
// engine as JSON, with bytes in base64url; the results go back the same way.
import {b64url} from './pin.ts';
import * as readers from '../check.ts';

const bytes = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c =>
    c.charCodeAt(0)
  );
const text = (b: ArrayBuffer | null): string | null =>
  b ? b64url(new Uint8Array(b)) : null;

/**
 * Read a list of credentials from the server, with each id as bytes.
 *
 * @param list - The list, if the server sent one.
 * @param what - The list's name, for the error.
 * @returns The credentials, each with its id decoded.
 */
const credentials = (list: unknown, what: string) =>
  readers
    .listOf(list ?? [], readers.rec, what)
    .map(c => ({...c, id: bytes(readers.str(c.id, 'id'))}));

/**
 * Tell if options for a new passkey have what the browser needs: who asks, for whom, and with which algorithms.
 *
 * @param o - The options, with bytes decoded.
 * @returns True if they can go to the browser.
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
 * Tell if options for signing in with a passkey have what the browser needs: the challenge.
 *
 * @param o - The options, with bytes decoded.
 * @returns True if they can go to the browser.
 */
function isRequest(
  o: Record<string, unknown>
): o is Record<string, unknown> & PublicKeyCredentialRequestOptions {
  readers.bytes(o.challenge, 'challenge');
  return true;
}

export const passkeysWork = (): boolean =>
  typeof PublicKeyCredential !== 'undefined';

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
