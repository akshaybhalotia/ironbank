// The browser's passkey prompts, on the page (workers can't run them). Options come from the server through the
// engine as JSON, with bytes in base64url; the results go back the same way.
import type {Json} from './util.ts';
import {b64url} from './pin.ts';

const bytes = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c =>
    c.charCodeAt(0)
  );
const text = (b: ArrayBuffer | null): string | null =>
  b ? b64url(new Uint8Array(b)) : null;

export const passkeysWork = (): boolean =>
  typeof PublicKeyCredential !== 'undefined';

export async function makePasskey(options: Json): Promise<Json> {
  const publicKey = {
    ...options,
    challenge: bytes(options.challenge),
    user: {...options.user, id: bytes(options.user.id)},
    excludeCredentials: (options.excludeCredentials ?? []).map((c: Json) => ({
      ...c,
      id: bytes(c.id),
    })),
  } as unknown as PublicKeyCredentialCreationOptions;
  const made = (await navigator.credentials.create({
    publicKey,
  })) as PublicKeyCredential;
  const r = made.response as AuthenticatorAttestationResponse;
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

export async function usePasskey(options: Json): Promise<Json> {
  const publicKey = {
    ...options,
    challenge: bytes(options.challenge),
    allowCredentials: (options.allowCredentials ?? []).map((c: Json) => ({
      ...c,
      id: bytes(c.id),
    })),
  } as unknown as PublicKeyCredentialRequestOptions;
  const got = (await navigator.credentials.get({
    publicKey,
  })) as PublicKeyCredential;
  const r = got.response as AuthenticatorAssertionResponse;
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
