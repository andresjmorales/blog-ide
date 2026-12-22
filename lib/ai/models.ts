import type { AiProvider } from "@/lib/ai/keys";

export type AiModelOption = {
  id: string;
  label: string;
  /** Short hint for the picker (speed / quality). */
  hint: string;
};

/** How much a Claude model thinks before replying (`output_config.effort`). */
export type AnthropicEffort = "low" | "medium" | "high";

/** Levels offered in the assistant's menu; unset keeps each model's own. */
export const EFFORT_CHOICES: Array<{ id: AnthropicEffort; label: string }> = [
  { id: "low", label: "Low (faster, cheaper)" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High (slower, more careful)" },
];

export type AnthropicModelOption = AiModelOption & {
  /** Sent on every request: API defaults differ between models. */
  effort: AnthropicEffort;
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
    id: "gpt-4o-mini",
    label: "GPT-4o mini",
    hint: "Default · fast",
  },
  {
    id: "gpt-4o",
    label: "GPT-4o",
    hint: "Higher quality",
  },
  {
    id: "gpt-4.1-mini",
    label: "GPT-4.1 mini",
    hint: "Fast · stronger",
  },
  {
    id: "gpt-4.1",
    label: "GPT-4.1",
    hint: "Strong writing",
  },
  {
    id: "gpt-5.4-mini",
    label: "GPT-5.4 mini",
    hint: "Current · fast",
  },
  {
    id: "gpt-5.4",
    label: "GPT-5.4",
    hint: "Current · stronger",
  },
  {
    id: "gpt-5.5",
    label: "GPT-5.5",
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
  const listed = [...ANTHROPIC_MODELS, ...OPENAI_MODELS].find((m) => m.id === id);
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
