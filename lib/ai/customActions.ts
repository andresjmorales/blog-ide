/** A quick action the writer made: a saved prompt beside the built-in ones. */
export type CustomAiAction = {
  id: string;
  label: string;
  prompt: string;
};

export const MAX_CUSTOM_ACTIONS = 12;
export const MAX_ACTION_LABEL = 24;
export const MAX_ACTION_PROMPT = 4000;

/** Saved prefs can be old, hand-edited or from another version: keep what's usable. */
export function normalizeCustomActions(value: unknown): CustomAiAction[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const actions: CustomAiAction[] = [];
  for (const item of value as Array<Partial<CustomAiAction> | null>) {
    if (
      typeof item?.id !== "string" ||
      typeof item.label !== "string" ||
      typeof item.prompt !== "string"
    ) {
      continue;
    }
    const label = item.label.trim().slice(0, MAX_ACTION_LABEL);
    const prompt = item.prompt.trim().slice(0, MAX_ACTION_PROMPT);
    if (!item.id || !label || !prompt || seen.has(item.id)) continue;
    seen.add(item.id);
    actions.push({ id: item.id, label, prompt });
  }
  return actions.slice(0, MAX_CUSTOM_ACTIONS);
}
