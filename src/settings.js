// @ts-check
import { DEFAULT_SETTINGS } from "./config.js";

/** @typedef {import("./config.js").Settings} Settings */

// storage.sync follows the Chrome profile and survives extension updates and reloads; uninstalling clears it.
const KEY = "settings";

/**
 * @param {unknown} stored
 * @returns {Settings}
 */
function withDefaults(stored) {
  return { ...DEFAULT_SETTINGS, .../** @type {Partial<Settings>} */ (stored ?? {}) };
}

export async function loadSettings() {
  return withDefaults((await chrome.storage.sync.get(KEY))[KEY]);
}

/** @param {Partial<Settings>} changes */
export async function saveSettings(changes) {
  await chrome.storage.sync.set({ [KEY]: { ...(await loadSettings()), ...changes } });
}

/** @param {(settings: Settings) => void} listener */
export function onSettingsChanged(listener) {
  chrome.storage.sync.onChanged.addListener((changes) => {
    if (changes[KEY]) {
      listener(withDefaults(changes[KEY].newValue));
    }
  });
}
