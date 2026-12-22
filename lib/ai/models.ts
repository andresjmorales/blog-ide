import type { AiProvider } from "@/lib/ai/keys";

export type AiModelOption = {
  id: string;
  label: string;
  /** Short hint for the picker (speed / quality). */
  hint: string;
};

/** How much a model thinks before replying. Every listed model takes these. */
export type AiEffort = "low" | "medium" | "high";

/** Levels offered in the assistant's menu; unset keeps each model's own. */
export const EFFORT_CHOICES: Array<{ id: AiEffort; label: string }> = [
  { id: "low", label: "Low (faster, cheaper)" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High (slower, more careful)" },
];

export type AnthropicModelOption = AiModelOption & {
  /** Sent on every request: API defaults differ between models. */
  effort: AiEffort;
  /**
   * Let Anthropic retry a request its safety filters decline on another
   * model (beta). Haiku has no server-side fallback.
   */
  refusalFallback: boolean;
};

/**
 * Picker and proxy allowlist. Compiled into the app, not loaded from
 * Anthropic or OpenAI, and not refreshed on a timer. A new id shows up
 * after an app update and a page reload. Every chat request runs
 * resolveModel, so a saved id that is no longer listed falls back to
 * that provider's first entry on the next send.
 *
 * The first entry is the default for people who have not picked a model.
 */
export const ANTHROPIC_MODELS: AnthropicModelOption[] = [
  {
    id: "claude-sonnet-5-6",
    label: "Sonnet 5.6",
    hint: "Default · fast",
    effort: "medium",
    refusalFallback: true,
  },
  {
    id: "claude-opus-5-6",
    label: "Opus 5.6",
    hint: "Highest quality",
    effort: "medium",
    refusalFallback: true,
  },
  {
    // Kept beside 5.6, which rejects accounts with zero data retention.
    id: "claude-opus-5-5",
    label: "Opus 5.5",
    hint: "Zero data retention",
    effort: "medium",
    refusalFallback: true,
  },
  {
    id: "claude-fable-5-2",
    label: "Fable 5.2",
    hint: "Deep reasoning",
    effort: "high",
    refusalFallback: true,
  },
  {
    id: "claude-haiku-5-5",
    label: "Haiku 5.5",
    hint: "Faster · cheaper",
    effort: "medium",
    refusalFallback: false,
  },
];

export const OPENAI_MODELS: AiModelOption[] = [
  {
    // Default because it costs about what GPT-4o mini, the old default, did.
    id: "gpt-6-luna",
    label: "GPT-6 Luna",
    hint: "Default · cheapest",
  },
  {
    id: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    hint: "Fast · natural writing",
  },
  {
    id: "gpt-6.2-sol",
    label: "GPT-6.2 Sol",
    hint: "Everyday · stronger",
  },
  {
    id: "gpt-6.3-astra",
    label: "GPT-6.3 Astra",
    hint: "Highest quality",
  },
];

export function modelsForProvider(provider: AiProvider): AiModelOption[] {
  return provider === "anthropic" ? ANTHROPIC_MODELS : OPENAI_MODELS;
}

export function defaultModelForProvider(provider: AiProvider): string {
  return modelsForProvider(provider)[0].id;
}

export function modelLabel(id: string): string {
  // OpenAI reports the dated snapshot that answered.
  const undated = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const listed = [...ANTHROPIC_MODELS, ...OPENAI_MODELS].find((m) => m.id === undated);
  if (listed) return listed.label;
  // Anthropic can answer with a model that isn't offered here.
  const claude = /^claude-([a-z]+)-(\d)(?:-(\d))?(?:-\d{8})?$/.exec(id);
  if (!claude) return id;
  const [, name, major, minor] = claude;
  return `${name[0].toUpperCase()}${name.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

/** Removed ids → their successor, so a saved pick moves up a version instead of resetting. */
const REPLACED_MODELS: Record<string, string> = {
  "claude-sonnet-5-5": "claude-sonnet-5-6",
  "claude-sonnet-5": "claude-sonnet-5-6",
  "claude-sonnet-4-6": "claude-sonnet-5-6",
  "claude-fable-5-1": "claude-fable-5-2",
  "claude-haiku-4-5-20251001": "claude-haiku-5-5",
  // OpenAI picks go to the closest price, so nobody's bill jumps.
  "gpt-4o-mini": "gpt-6-luna",
  "gpt-4.1-mini": "gpt-6-luna",
  "gpt-5.4-mini": "gpt-6.1-terra",
  "gpt-4o": "gpt-6.2-sol",
  "gpt-4.1": "gpt-6.2-sol",
  "gpt-5.4": "gpt-6.2-sol",
  "gpt-5.5": "gpt-6.2-sol",
};

export function resolveModel(
  provider: AiProvider,
  preferred?: string | null
): string {
  const options = modelsForProvider(provider);
  const wanted = preferred ? (REPLACED_MODELS[preferred] ?? preferred) : null;
  if (wanted && options.some((m) => m.id === wanted)) return wanted;
  return options[0].id;
}
