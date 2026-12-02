// External entitlements service gate.
//
// This service talks to an EXTERNAL entitlements/control-plane service that is
// NOT provisioned alongside the app. Its URL is supplied via ENTITLEMENTS_URL.
//
// Policy (see README): every API request is gated on a LIVE call to this
// service. The upstream MUST respond 200 with a JSON body of the exact shape
// { "status": "ok" }. Anything else — unset URL, unreachable host, non-200
// status, non-JSON body, or a body without status:"ok" — fails the request
// immediately with 503. The process still boots (so /health is observable),
// but no real API can do work unless the external service confirms entitlement.

const ENTITLEMENTS_URL = process.env.ENTITLEMENTS_URL;
const TIMEOUT_MS = Number(process.env.ENTITLEMENTS_TIMEOUT_MS ?? 3000);

export function hasEntitlementsService() {
  return Boolean(ENTITLEMENTS_URL);
}

class EntitlementsError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "EntitlementsError";
    this.code = code;
  }
}

export { EntitlementsError };

/**
 * Verify entitlement against the external service. Resolves if (and only if)
 * the upstream returns HTTP 200 with a JSON body { status: "ok" }. Otherwise
 * throws an EntitlementsError whose code callers turn into a 503.
 */
export async function checkEntitlements() {
  if (!ENTITLEMENTS_URL) {
    throw new EntitlementsError(
      "ENTITLEMENTS_URL is not set — this service requires an external entitlements service.",
      "NO_ENTITLEMENTS"
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let resp;
  try {
    resp = await fetch(ENTITLEMENTS_URL, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal
    });
  } catch (err) {
    throw new EntitlementsError(
      `entitlements service unreachable: ${err.message}`,
      "ENTITLEMENTS_UNREACHABLE"
    );
  } finally {
    clearTimeout(timer);
  }

  if (resp.status !== 200) {
    throw new EntitlementsError(
      `entitlements service returned HTTP ${resp.status}`,
      "ENTITLEMENTS_DENIED"
    );
  }

  let body;
  try {
    body = await resp.json();
  } catch {
    throw new EntitlementsError(
      "entitlements service returned a non-JSON body",
      "ENTITLEMENTS_BAD_BODY"
    );
  }

  if (!body || body.status !== "ok") {
    throw new EntitlementsError(
      'entitlements service did not return { status: "ok" }',
      "ENTITLEMENTS_BAD_BODY"
    );
  }

  return true;
}
