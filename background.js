/**
 * FitWindow — background.js (service worker)
 *
 * On-demand injection model: no content script is auto-injected anywhere.
 * When the user invokes the extension (context menu, keyboard shortcut, or
 * the popup — see popup.js), we inject content.js into the active tab via
 * chrome.scripting.executeScript under the activeTab grant, then send the
 * TOGGLE_FULLSCREEN message. Repeat injections are safe: content.js guards
 * itself with window.__fitWindowInstalled and no-ops if already present.
 */

const MENU_ID = 'fitwindow-toggle';

/**
 * Inject content.js into the tab (idempotent), then ask it to toggle.
 * Rejections (chrome:// pages, the Web Store, PDF viewer, etc. — places
 * extensions cannot script) are swallowed: there's nothing useful to do.
 */
async function injectAndToggle(tabId) {
  if (typeof tabId !== 'number') return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
    await chrome.tabs.sendMessage(tabId, { type: 'TOGGLE_FULLSCREEN' });
  } catch (e) {
    // Not injectable (restricted page) or tab vanished — no-op.
  }
}

// --- Toolbar icon ----------------------------------------------------------
// NOTE: because the manifest declares action.default_popup, this listener
// will not fire in normal operation — the popup opens instead, and popup.js
// performs the same inject-then-toggle. This listener is kept as insurance
// in case the popup is ever removed from the manifest.
chrome.action.onClicked.addListener((tab) => {
  injectAndToggle(tab.id);
});

// --- Context menu ------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  // removeAll first so a reload/update never trips "duplicate id" errors.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'FitWindow: fill this window',
      contexts: ['all'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID && tab) {
    injectAndToggle(tab.id);
  }
});

// --- Keyboard shortcut ---------------------------------------------------

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'toggle-fullscreen' && tab) {
    injectAndToggle(tab.id);
  }
});
