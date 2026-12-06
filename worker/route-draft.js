const SCALARS = new Set(['string', 'integer', 'number', 'boolean']);
const SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'additionalProperties', 'description', 'title']);
const FIELD_KEYS = new Set(['type', 'description', 'title', 'example']);
const MAX_ACCOUNT_COMPONENT = 18_446_744_073_709_551_615n;

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseOrigin(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.pathname === '/' && !url.username && !url.password &&
      !url.search && !url.hash ? url : null;
  } catch {
    return null;
  }
}

export function createRouteDraft(input) {
  const { openapi, origin, path, slug, amount, recipient } = input ?? {};
  const upstreamOrigin = parseOrigin(origin);
  if (!upstreamOrigin) return { error: 'Enter an HTTPS origin such as https://api.example.com.' };
  if (typeof path !== 'string' || path.length > 1024 || !/^\/(?!\/)/.test(path) || /[{}?#\\%\s]/.test(path)) {
    return { error: 'Enter a concrete POST path such as /lookup.' };
  }
  if (typeof slug !== 'string' || slug.length > 80 || !/^[a-z0-9-]+$/.test(slug)) {
    return { error: 'Use lowercase letters, numbers, or hyphens for the route name.' };
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) return { error: 'Enter a positive price in whole tinybars.' };
  if (typeof recipient !== 'string' || !/^\d{1,20}\.\d{1,20}\.\d{1,20}$/.test(recipient)
    || recipient.split('.').some(part => BigInt(part) > MAX_ACCOUNT_COMPONENT)) {
    return { error: 'Enter a public Hedera account ID such as 0.0.1234.' };
  }

  const item = openapi?.paths?.[path];
  const operation = item?.post;
  if (!object(operation) || Object.hasOwn(item, 'parameters') || Object.hasOwn(operation, 'parameters')) {
    return { error: 'Choose a POST operation without OpenAPI path or query parameters.' };
  }
  const schema = operation.requestBody?.content?.['application/json']?.schema;
  if (!object(schema) || schema.type !== 'object' || !object(schema.properties)
    || Object.keys(schema).some(key => !SCHEMA_KEYS.has(key))
    || (Object.hasOwn(schema, 'additionalProperties') && typeof schema.additionalProperties !== 'boolean')) {
    return { error: 'The POST operation needs an inline, flat JSON object schema.' };
  }
  const fields = Object.entries(schema.properties);
  if (fields.some(([, field]) => !object(field) || !SCALARS.has(field.type)
    || Object.keys(field).some(key => !FIELD_KEYS.has(key)))) {
    return { error: 'Use only unconstrained string, integer, number, or boolean request fields.' };
  }
  const required = Object.hasOwn(schema, 'required') ? schema.required : [];
  if (!Array.isArray(required) || required.some(key => typeof key !== 'string' || !Object.hasOwn(schema.properties, key))) {
    return { error: 'The required list must reference fields in the request schema.' };
  }

  return {
    slug,
    description: typeof operation.summary === 'string' ? operation.summary : slug,
    upstream: new URL(path, upstreamOrigin).href,
    request: { properties: Object.fromEntries(fields.map(([key, field]) => [key, field.type])), required },
    amount,
    asset: '0.0.0',
    recipient,
  };
}
