import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { readJson } from './json.js';
import { createRouteDraft } from './route-draft.js';
import { readApiMetrics } from './metrics.js';
import { rpcDemoRoutes } from './rpc.js';

const SESSION_COOKIE = '__Host-looker-provider';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;
const encoder = new TextEncoder();
const postActions = new Set(['register/options', 'register/verify', 'sign-in/options', 'sign-in/verify', 'sign-out', 'draft']);
const getActions = new Set(['session', 'metrics']);

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function error(message, status) {
  return json({ error: message }, status);
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function sessionCookie(token, lifetime) {
  return `${SESSION_COOKIE}=${token}; Max-Age=${lifetime}; Path=/; Secure; HttpOnly; SameSite=Strict`;
}

async function hash(token) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function sessionHash(request) {
  const match = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-looker-provider=([a-f0-9-]{72})(?:;|$)/);
  return match ? hash(match[1]) : null;
}

async function signIn(db, credentialId) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await db.prepare('INSERT INTO provider_sessions VALUES (?, ?, ?)')
    .bind(await hash(token), credentialId, now() + SESSION_SECONDS).run();
  return json({ signedIn: true }, 200, { 'Set-Cookie': sessionCookie(token, SESSION_SECONDS) });
}

async function begin(db, rpID, flow) {
  const registering = flow === 'register';
  const user = registering ? crypto.randomUUID() : null;
  const options = registering
    ? await generateRegistrationOptions({
      rpName: 'Looker', rpID, userName: `provider-${user.slice(0, 8)}`,
      userID: encoder.encode(user), attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      supportedAlgorithmIDs: [-7, -257],
    })
    : await generateAuthenticationOptions({ rpID, userVerification: 'required' });
  const challengeId = crypto.randomUUID();
  await db.prepare('INSERT INTO provider_challenges VALUES (?, ?, ?, ?, ?)')
    .bind(challengeId, flow, options.challenge, options.user?.id ?? null, now() + CHALLENGE_SECONDS).run();
  return json({ challengeId, options });
}

async function finish(request, url, db, flow) {
  const body = await readJson(request, 16384, 'Passkey response required', 'Passkey response is too large');
  if (body instanceof Response) return body;
  const { challengeId, response } = body ?? {};
  if (typeof challengeId !== 'string' || typeof response?.id !== 'string') {
    return error('Invalid passkey response.', 400);
  }
  const attempt = await db.prepare(
    'DELETE FROM provider_challenges WHERE id = ? AND flow = ? AND expires_at > ? RETURNING challenge, user_handle'
  ).bind(challengeId, flow, now()).first();
  if (!attempt) return error('This passkey request expired. Try again.', 400);

  const expected = {
    response, expectedChallenge: attempt.challenge, expectedOrigin: url.origin,
    expectedRPID: url.hostname, requireUserVerification: true,
  };
  if (flow === 'register') {
    let result;
    try {
      result = await verifyRegistrationResponse(expected);
    } catch {
      return error('Could not verify the new passkey.', 401);
    }
    if (!result.verified) return error('Could not verify the new passkey.', 401);
    const { id, publicKey, counter } = result.registrationInfo.credential;
    const created = await db.prepare('INSERT INTO provider_passkeys VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .bind(id, attempt.user_handle, btoa(String.fromCharCode(...publicKey)), counter).run();
    if (created.meta.changes !== 1) return error('This passkey is already registered. Sign in with it.', 409);
    return signIn(db, id);
  }

  const passkey = await db.prepare('SELECT * FROM provider_passkeys WHERE id = ?').bind(response.id).first();
  const userHandle = response.response?.userHandle;
  if (!passkey || (userHandle != null && userHandle !== passkey.user_handle)) {
    return error('This passkey is unavailable. Use the passkey you registered with Looker.', 401);
  }
  let result;
  try {
    result = await verifyAuthenticationResponse({
      ...expected,
      credential: {
        id: passkey.id, counter: passkey.counter,
        publicKey: Uint8Array.from(atob(passkey.public_key), char => char.charCodeAt(0)),
      },
    });
  } catch {
    return error('Could not verify the passkey.', 401);
  }
  if (!result.verified) return error('Could not verify the passkey.', 401);
  const updated = await db.prepare('UPDATE provider_passkeys SET counter = ? WHERE id = ? AND counter = ?')
    .bind(result.authenticationInfo.newCounter, passkey.id, passkey.counter).run();
  if (updated.meta.changes !== 1) return error('Sign-in changed in another tab. Try again.', 409);
  return signIn(db, passkey.id);
}

export async function handleProvider(request, url, env) {
  const db = env.PROMPTS;
  const action = url.pathname.slice('/api/provider/'.length);
  if (!getActions.has(action) && !postActions.has(action)) return error('Not found.', 404);
  const method = getActions.has(action) ? 'GET' : 'POST';
  if (request.method !== method) return new Response(null, { status: 405, headers: { Allow: method } });
  if (method === 'POST' && request.headers.get('Origin') !== url.origin) {
    return error('Expected a same-origin request.', 403);
  }

  switch (action) {
    case 'register/options': return begin(db, url.hostname, 'register');
    case 'sign-in/options': return begin(db, url.hostname, 'sign-in');
    case 'register/verify': return finish(request, url, db, 'register');
    case 'sign-in/verify': return finish(request, url, db, 'sign-in');
  }

  const tokenHash = await sessionHash(request);
  if (action === 'sign-out') {
    if (tokenHash) await db.prepare('DELETE FROM provider_sessions WHERE token_hash = ?').bind(tokenHash).run();
    return json({ signedIn: false }, 200, { 'Set-Cookie': sessionCookie('', 0) });
  }
  const signedIn = Boolean(tokenHash && await db.prepare(
    'SELECT 1 FROM provider_sessions WHERE token_hash = ? AND expires_at > ?'
  ).bind(tokenHash, now()).first());
  if (action === 'session') return json({ signedIn });
  if (!signedIn) return error('Sign in to continue.', 401);
  if (action === 'metrics') return json(await readApiMetrics(db, rpcDemoRoutes(env).upstream === 'custom'));

  const body = await readJson(request, 512 * 1024, 'Enter route details', 'Route draft is too large');
  if (body instanceof Response) return body;
  const draft = createRouteDraft(body);
  return draft.error ? error(draft.error, 400) : json(draft);
}

export async function pruneProviderSessions(db, cutoff) {
  await db.batch([
    db.prepare('DELETE FROM provider_challenges WHERE expires_at <= ?').bind(cutoff),
    db.prepare('DELETE FROM provider_sessions WHERE expires_at <= ?').bind(cutoff),
  ]);
}
