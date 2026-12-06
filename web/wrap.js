import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import example from '../examples/openapi.json';

const auth = document.getElementById('provider-auth');
const builder = document.getElementById('provider-builder');
const status = document.getElementById('provider-status');
const register = document.getElementById('passkey-register');
const signIn = document.getElementById('passkey-sign-in');
const signOut = document.getElementById('provider-sign-out');
const form = builder.querySelector('form');
const spec = document.getElementById('provider-spec');
const source = document.getElementById('provider-json');
const specStatus = document.getElementById('provider-spec-status');
const draftStatus = document.getElementById('provider-draft-status');
const path = document.getElementById('provider-path');
const origin = document.getElementById('provider-origin');
const preview = document.getElementById('provider-preview');
const result = document.getElementById('provider-result');
const download = document.getElementById('provider-download');
let openapi;
let downloadUrl;
let preparedPasskeys = {};

async function api(action, method = 'POST', payload) {
  const request = { method };
  if (payload !== undefined) {
    request.headers = { 'Content-Type': 'application/json' };
    request.body = JSON.stringify(payload);
  }
  const response = await fetch('/api/provider/' + action, request);
  const isJson = response.headers.get('Content-Type')?.includes('application/json');
  const body = isJson ? await response.json() : await response.text();
  if (!response.ok) {
    const message = response.status < 500 && (typeof body === 'string' ? body : body.error);
    throw new Error(message || 'Looker could not complete the request. Try again.');
  }
  return body;
}

function showSession(signedIn) {
  auth.hidden = signedIn;
  builder.hidden = !signedIn;
  if (!signedIn) void preparePasskeys();
}

async function preparePasskeys() {
  register.disabled = true;
  signIn.disabled = true;
  if (!browserSupportsWebAuthn()) {
    status.textContent = 'This browser does not support passkeys.';
    return;
  }
  preparedPasskeys = {};
  try {
    const [registration, signInOptions] = await Promise.all([
      api('register/options'), api('sign-in/options'),
    ]);
    preparedPasskeys = { register: registration, 'sign-in': signInOptions, expiresAt: Date.now() + 4 * 60 * 1000 };
  } catch (error) {
    status.textContent = error.message;
  } finally {
    register.disabled = false;
    signIn.disabled = false;
  }
}

async function authenticate(action, usePasskey) {
  if (!preparedPasskeys[action] || Date.now() >= preparedPasskeys.expiresAt) {
    status.textContent = 'Refreshing the passkey prompt. Choose your sign-in option again in a moment.';
    await preparePasskeys();
    return;
  }
  const { challengeId, options } = preparedPasskeys[action];
  preparedPasskeys = {};
  register.disabled = true;
  signIn.disabled = true;
  status.textContent = 'Follow the prompt from your browser.';
  try {
    const response = await usePasskey({ optionsJSON: options });
    await api(action + '/verify', 'POST', { challengeId, response });
    status.textContent = 'Signed in.';
    showSession(true);
    source.focus();
  } catch (error) {
    status.textContent = error.message || 'Could not use that passkey.';
    showSession(false);
  }
}

function clearPreview() {
  result.hidden = true;
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = undefined;
  download.removeAttribute('href');
}

register.addEventListener('click', () => authenticate('register', startRegistration));
signIn.addEventListener('click', () => authenticate('sign-in', startAuthentication));
signOut.addEventListener('click', async () => {
  signOut.disabled = true;
  try {
    await api('sign-out');
    form.reset();
    resetSpec();
    specStatus.textContent = '';
    draftStatus.textContent = '';
    clearPreview();
    status.textContent = 'Signed out.';
    showSession(false);
    signIn.focus();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    signOut.disabled = false;
  }
});

function resetSpec() {
  openapi = undefined;
  path.disabled = true;
  preview.disabled = true;
  path.replaceChildren(new Option('Load an OpenAPI spec first', ''));
}

function loadOperations() {
  resetSpec();
  clearPreview();
  draftStatus.textContent = '';
  try {
    const parsed = JSON.parse(source.value);
    const paths = Object.entries(parsed?.paths ?? {}).filter(([name, item]) =>
      /^\/(?!\/)/.test(name) && !/[{}?#\\%\s]/.test(name) && item?.post?.requestBody?.content?.['application/json']?.schema
    );
    if (!paths.length) throw new Error('No concrete POST operation with a JSON request was found.');
    openapi = parsed;
    path.replaceChildren(...paths.map(([name]) => new Option('POST ' + name, name)));
    if (!origin.value) {
      const firstServer = parsed.servers?.[0]?.url;
      if (typeof firstServer === 'string' && firstServer.startsWith('https://')) {
        try { origin.value = new URL(firstServer).origin; } catch { /* Leave the field available for manual entry. */ }
      }
    }
    path.disabled = false;
    preview.disabled = false;
    specStatus.textContent = paths.length === 1 ? 'One POST operation found.' : paths.length + ' POST operations found.';
  } catch (error) {
    specStatus.textContent = error instanceof SyntaxError ? 'Paste valid OpenAPI JSON or upload a JSON file.' : error.message;
  }
}

spec.addEventListener('change', async () => {
  const file = spec.files[0];
  if (!file) return;
  if (file.size > 500 * 1024) {
    specStatus.textContent = 'Choose an OpenAPI JSON file under 500 KiB.';
    return;
  }
  try {
    const content = await file.text();
    if (spec.files[0] !== file) return;
    source.value = content;
    loadOperations();
  } catch {
    specStatus.textContent = 'Could not read the file. Try uploading it again or pasting the JSON.';
  }
});
source.addEventListener('input', () => {
  resetSpec();
  specStatus.textContent = 'Choose Find POST endpoints to use this spec.';
});
document.getElementById('provider-read').addEventListener('click', loadOperations);
document.getElementById('provider-example').addEventListener('click', () => {
  spec.value = '';
  source.value = JSON.stringify(example, null, 2);
  form.elements.origin.value = 'https://api.example.com';
  form.elements.slug.value = 'lookup';
  form.elements.amount.value = '100000';
  form.elements.recipient.value = '0.0.1234';
  loadOperations();
  specStatus.textContent = 'Example loaded. Replace the sample values with your own before using the draft.';
});

form.addEventListener('input', clearPreview);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!openapi) return;
  const submitted = Object.fromEntries(new FormData(form));
  const specAtSubmit = openapi;
  preview.disabled = true;
  draftStatus.textContent = 'Validating the route…';
  clearPreview();
  try {
    const draft = await api('draft', 'POST', { ...submitted, amount: Number(submitted.amount), openapi });
    const current = Object.fromEntries(new FormData(form));
    if (openapi !== specAtSubmit || Object.keys(submitted).some(key => submitted[key] !== current[key])) {
      draftStatus.textContent = 'Review the updated fields and preview again.';
      return;
    }
    document.getElementById('preview-route').textContent = 'POST /call/' + draft.slug;
    document.getElementById('preview-amount').textContent = draft.amount.toLocaleString() + ' tinybars';
    document.getElementById('preview-recipient').textContent = draft.recipient;
    downloadUrl = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2) + '\n'], { type: 'application/json' }));
    download.href = downloadUrl;
    download.download = draft.slug + '.json';
    result.hidden = false;
    draftStatus.textContent = 'Route draft ready.';
  } catch (error) {
    draftStatus.textContent = error.message;
  } finally {
    preview.disabled = !openapi;
  }
});

try {
  const session = await api('session', 'GET');
  showSession(session.signedIn);
} catch (error) {
  status.textContent = error.message;
  showSession(false);
}
