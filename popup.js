/**
 * FitWindow — popup.js
 *
 * The toolbar click opens this popup (so chrome.action.onClicked never
 * fires). That means the popup itself is an activeTab-granting entry point:
 * it must do the same inject-then-toggle dance background.js does for the
 * context menu and keyboard shortcut. Injection is idempotent — content.js
 * no-ops if window.__fitWindowInstalled is already set.
 */

document.getElementById('toggle-btn').addEventListener('click', async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || typeof activeTab.id !== 'number') {
    window.close();
    return;
  }

  try {
    // Inject on demand (no-op if already present), then toggle.
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['content.js'],
    });
    await chrome.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_FULLSCREEN' });
  } catch (e) {
    // Restricted page (chrome://, Web Store, PDF viewer) — nothing to do.
  }

  window.close();
});
