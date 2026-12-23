/**
 * Registers the dedicated "Mock Replay Harness" panel inside Chrome Developer Tools.
 */

if (
  typeof chrome !== "undefined" &&
  chrome.devtools &&
  chrome.devtools.panels &&
  typeof chrome.devtools.panels.create === "function"
) {
  chrome.devtools.panels.create("Mock Replay Harness", "icons/icon-32.png", "panel.html");
}
