// Чем подписывать пакет macOS. Без сертификата - ad hoc: такая сборка запускается, но Gatekeeper скачанную не откроет.

const NOTARY = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];

/** null - ad hoc. Набор переменных нотаризации задаётся целиком и только вместе с сертификатом. */
export function signingPlan(env) {
  const identity = env.MACOS_SIGN_IDENTITY;
  const missing = NOTARY.filter((name) => !env[name]);
  const notarize = missing.length < NOTARY.length;
  if (notarize && missing.length > 0) throw new Error(`нотаризация: не заданы ${missing.join(', ')}`);
  if (notarize && !identity) throw new Error('нотаризация без MACOS_SIGN_IDENTITY невозможна');
  if (!identity) return null;
  return {
    identity,
    ...(env.MACOS_SIGN_KEYCHAIN && { keychain: env.MACOS_SIGN_KEYCHAIN }),
    ...(notarize && { notary: { appleApiKey: env.APPLE_API_KEY, appleApiKeyId: env.APPLE_API_KEY_ID, appleApiIssuer: env.APPLE_API_ISSUER } }),
  };
}
