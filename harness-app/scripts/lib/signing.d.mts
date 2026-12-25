export function signingPlan(env: Readonly<Record<string, string | undefined>>): {
  identity: string;
  keychain?: string;
  notary?: { appleApiKey: string; appleApiKeyId: string; appleApiIssuer: string };
} | null;
