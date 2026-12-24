/**
 * dsh-gap-drop-pinball — host half.
 *
 * Everything runs in the browser client (client.js). This entry only exists so
 * the bundle patch can resolve a Host row without touching window/document.
 */
export const name = "gap-drop-pinball";

export function apply() {
  /* Pure client-side game: no Host state or tools. */
}

export default { name, apply };
