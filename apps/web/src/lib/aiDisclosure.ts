/** The disclosure version changes when the processing purpose or providers change. */
export const AI_CONSENT_VERSION = "2026-12-04";
export const AI_PROVIDERS = {
  anthropic: { id: "anthropic", name: "Anthropic", privacyUrl: "https://www.anthropic.com/legal/privacy" },
  openai: { id: "openai", name: "OpenAI", privacyUrl: "https://openai.com/policies/privacy-policy/" },
} as const;
