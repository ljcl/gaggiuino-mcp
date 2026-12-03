import { loadPrompts } from "./loader";
import { getAllProfilesText } from "./profiles";

/** The prompt in `data/prompts.yaml` that carries the dial-in guidance. */
export const DIAL_IN_PROMPT_NAME = "espresso_shot_analyst";

/** The template's placeholders. The pattern names every key `values` holds. */
const PLACEHOLDER = /\{(user_context|profiles_text)\}/g;

/**
 * The dial-in guidance, rendered from the loaded template.
 *
 * Two surfaces serve this same text — the `get_dial_in_guidance` tool, for a
 * model that needs it mid-conversation, and the `espresso_shot_analyst` prompt,
 * for a user who invokes it deliberately. This is the only place the template
 * is interpolated, so a placeholder added to the YAML is substituted
 * identically on both.
 *
 * Returns `undefined` when the prompt is missing from `prompts.yaml`, so each
 * caller can fail the way its own protocol expects — the tool returns an
 * `isError` result, the prompt throws.
 *
 * The values are user text, so they go in verbatim. Two things keep them
 * verbatim. A replacer function, because a replacement *string* expands `$&`,
 * `` $` ``, `$'` and `$$`, and `user_context` or a profile override can hold
 * any of them. One pass over the template, because a second pass would scan
 * the text the first pass put in: a `user_context` that quotes
 * `{profiles_text}` would get the profile list, and the template's own
 * placeholder would stay raw.
 *
 * Every occurrence of a placeholder is filled in, not only the first. The old
 * string replace filled in only the first, so a `prompts.local.yaml` template
 * that repeats a placeholder renders differently now. The bundled template
 * names each one once, so its text did not change.
 */
export function renderDialInGuidance(): string | undefined {
  const prompt = loadPrompts()[DIAL_IN_PROMPT_NAME];
  if (!prompt) return undefined;
  const values = {
    profiles_text: getAllProfilesText(),
    user_context: prompt.userContext ?? "",
  };
  return prompt.template.replace(
    PLACEHOLDER,
    (_match, name: keyof typeof values) => values[name],
  );
}

/** What a caller says when `renderDialInGuidance()` comes back empty. */
export const MISSING_GUIDANCE_TEXT = `Dial-in guidance is not configured on this server (prompt '${DIAL_IN_PROMPT_NAME}' is missing from prompts.yaml).`;
