/**
 * FitWindow — content.js
 *
 * Makes a video/image/iframe/canvas fill the browser window using pure CSS
 * (position: fixed + viewport units), instead of the OS-level Fullscreen API.
 * This keeps the "fullscreen" confined to the browser window's bounds, which
 * matters for split-screen setups where the window itself isn't full-screen.
 *
 * Injection model: this script is NOT auto-injected. background.js (or
 * popup.js) injects it on demand via chrome.scripting.executeScript the
 * first time the user invokes the extension on a tab, then messages it.
 * Re-injection is a safe no-op thanks to the __fitWindowInstalled guard.
 * Consequence: on the very first invocation there is no right-click/hover
 * history, so target selection falls back to the page-wide "largest valid
 * video" search — which is the right default anyway. From then on the
 * script stays resident and tracks right-clicks/hovers normally.
 */

(() => {
  // No-op if we've already been injected into this page (executeScript is
  // called on every invocation; only the first one does setup).
  if (window.__fitWindowInstalled) return;
  window.__fitWindowInstalled = true;

  const MEDIA_SELECTOR = 'video, iframe, canvas, img';
  const FULLSCREEN_CLASS = '__wf-fullscreen-active';
  const HTML_LOCK_CLASS = '__wf-html-lock';
  const BODY_LOCK_CLASS = '__wf-body-lock';
  const BUTTON_CLASS = '__wf-toggle-btn';

  // ---- State -----------------------------------------------------------

  // The element currently expanded to fill the window (or null).
  let currentFullscreenEl = null;

  // Stores each element's pre-fullscreen inline style + original DOM
  // position so we can restore both exactly on exit. Keyed by element so
  // it's GC'd automatically once the element is gone.
  const originalStyles = new WeakMap();

  // Last element the user right-clicked / hovered, used to pick a sensible
  // target when the user triggers fullscreen via context menu, popup, or
  // keyboard shortcut rather than clicking the on-element button directly.
  let lastRightClickedEl = null;
  let lastHoveredMediaEl = null;

  // ---- Helpers -----------------------------------------------------------

  function isMediaTag(el) {
    return !!el && MEDIA_SELECTOR.split(', ').includes(el.tagName ? el.tagName.toLowerCase() : '');
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    return true;
  }

  function area(el) {
    const rect = el.getBoundingClientRect();
    return rect.width * rect.height;
  }

  // Area of el's bounding rect clipped to the viewport — used to rank
  // multiple <video> candidates so an off-screen/barely-visible video never
  // outranks the one actually on screen, even if its raw box is bigger.
  function visibleArea(el) {
    const rect = el.getBoundingClientRect();
    const x1 = Math.max(rect.left, 0);
    const y1 = Math.max(rect.top, 0);
    const x2 = Math.min(rect.right, window.innerWidth);
    const y2 = Math.min(rect.bottom, window.innerHeight);
    return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  }

  // A <video> only counts as a real, playable target if it has decoded
  // dimensions (rules out stub/placeholder <video> tags used for overlays)
  // and is actually visible. This is the mandatory gate that keeps overlay
  // graphics (paused-state thumbnails, logos, play buttons) from ever being
  // picked over the real player.
  function isValidVideo(el) {
    if (!el || el.tagName !== 'VIDEO') return false;
    if (!(el.videoWidth > 0 && el.videoHeight > 0)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return true;
  }

  function findBestVideo(root) {
    if (!root || !root.querySelectorAll) return null;
    const videos = Array.from(root.querySelectorAll('video')).filter(isValidVideo);
    if (videos.length === 0) return null;
    videos.sort((a, b) => visibleArea(b) - visibleArea(a));
    return videos[0];
  }

  // Priority order for the non-video fallback (used only when no valid
  // <video> exists anywhere on the page).
  const FALLBACK_TAG_PRIORITY = ['iframe', 'canvas', 'img'];

  function bestCandidateWithin(root, tags) {
    for (const tag of tags) {
      const els = Array.from(root.querySelectorAll(tag)).filter(isVisible);
      if (els.length === 0) continue;
      els.sort((a, b) => area(b) - area(a));
      return els[0];
    }
    return null;
  }

  function findNonVideoTarget(startEl) {
    if (isMediaTag(startEl) && startEl.tagName !== 'VIDEO' && isVisible(startEl)) {
      return startEl;
    }
    if (startEl && startEl.querySelectorAll) {
      const candidate = bestCandidateWithin(startEl, FALLBACK_TAG_PRIORITY);
      if (candidate) return candidate;
    }
    return bestCandidateWithin(document, FALLBACK_TAG_PRIORITY);
  }

  // How many ancestor levels up from startEl we'll search for a nearby
  // <video> before giving up and searching the whole page.
  const VIDEO_SEARCH_RADIUS_LEVELS = 5;

  /**
   * Given a starting element (last right-clicked / hovered), find the best
   * element to fullscreen:
   *  1. If startEl IS a <video>, or is a descendant of one, use that video
   *     directly — never substitute a sibling overlay element (paused-state
   *     thumbnail, logo, play-button graphic, etc).
   *  2. Otherwise walk up a few ancestor levels from startEl, searching each
   *     level's descendants for a valid <video> (real dimensions, visible).
   *     Prefer the one with the largest viewport-visible area.
   *  3. If no valid <video> is found nearby, fall back to the best valid
   *     <video> anywhere on the page.
   *  4. Only if there is truly no valid <video> on the page do we fall back
   *     to the iframe > canvas > img search.
   */
  function findTargetElement(startEl) {
    if (startEl && startEl.nodeType === Node.TEXT_NODE) {
      startEl = startEl.parentElement;
    }

    const videoAncestor = startEl && startEl.closest ? startEl.closest('video') : null;
    if (videoAncestor) {
      // Explicitly targeted video wins outright, even if metadata hasn't
      // finished loading yet (videoWidth/Height briefly 0) — the user
      // clicked/hovered it directly, so never substitute something else.
      return videoAncestor;
    }

    if (startEl) {
      let node = startEl;
      for (let depth = 0; depth < VIDEO_SEARCH_RADIUS_LEVELS && node; depth++) {
        const found = findBestVideo(node);
        if (found) return found;
        node = node.parentElement;
      }
    }

    const pageVideo = findBestVideo(document);
    if (pageVideo) return pageVideo;

    return findNonVideoTarget(startEl);
  }

  /** True if the browser is currently in real OS-level fullscreen. */
  function isNativeFullscreenActive() {
    return !!document.fullscreenElement;
  }

  // ---- Core toggle logic ---------------------------------------------------

  function toggleWindowFullscreen(el) {
    if (!el) return;

    // Don't fight with real OS fullscreen (e.g. user already hit the native
    // fullscreen button on a video player).
    if (isNativeFullscreenActive()) return;

    if (currentFullscreenEl === el) {
      exitWindowFullscreen();
    } else {
      // If a different element is already expanded, restore it first.
      if (currentFullscreenEl) {
        exitWindowFullscreen();
      }
      enterWindowFullscreen(el);
    }
  }

  function enterWindowFullscreen(el) {
    // Save exact original inline style AND DOM position so we can restore
    // both verbatim on exit.
    originalStyles.set(el, {
      cssText: el.style.cssText,
      className: el.className,
      parentNode: el.parentNode,
      nextSibling: el.nextSibling,
    });

    el.classList.add(FULLSCREEN_CLASS);

    const isMediaWithAspect = el.tagName === 'VIDEO' || el.tagName === 'IMG';

    // Use !important on every property so we win against page CSS that
    // also uses !important (e.g. player themes, ad overlays).
    const rules = [
      'position: fixed !important',
      'top: 0 !important',
      'left: 0 !important',
      'right: 0 !important',
      'bottom: 0 !important',
      'width: 100vw !important',
      'height: 100vh !important',
      'max-width: 100vw !important',
      'max-height: 100vh !important',
      'margin: 0 !important',
      'padding: 0 !important',
      'border: 0 !important',
      'z-index: 2147483647 !important',
      'background: #000 !important',
      'transform: none !important',
    ];

    if (isMediaWithAspect) {
      rules.push('object-fit: contain !important');
    }

    // Append (not replace) so any critical inline styles the page relies on
    // for JS bookkeeping remain, while our rules still win via !important.
    el.style.cssText = el.style.cssText + ';' + rules.join(';') + ';';

    // Reparent directly under <body>. This is essential, not cosmetic: if
    // any ancestor has transform/filter/perspective/contain/
    // will-change:transform, that ancestor becomes the containing block for
    // position:fixed descendants, and our "fullscreen" element would only
    // fill THAT ancestor's box instead of the real browser viewport (this
    // is exactly what happens inside Twitch's player chrome). Moving the
    // element to be a direct child of <body> guarantees position:fixed is
    // resolved against the viewport.
    document.body.appendChild(el);

    // Lock page scroll / prevent the rest of the page from peeking through.
    document.documentElement.classList.add(HTML_LOCK_CLASS);
    document.body.classList.add(BODY_LOCK_CLASS);

    injectLockStyleSheet();

    currentFullscreenEl = el;
  }

  function exitWindowFullscreen() {
    if (!currentFullscreenEl) return;
    const el = currentFullscreenEl;
    const saved = originalStyles.get(el);

    // The restore is wrapped so that no matter what the host page did to
    // the DOM while we were fullscreened (SPA teardown, player rebuild),
    // we NEVER leave the page scroll-locked or our state dangling.
    try {
      if (saved) {
        el.style.cssText = saved.cssText;
        el.className = saved.className;

        // Move it back to exactly where it came from — but only if the
        // original parent is still in the document. If the site tore down
        // that subtree while we were fullscreened (YouTube/Twitch SPA
        // navigation), forcing the element back into a disconnected parent
        // would orphan it; instead leave it where it is (under <body>,
        // styles stripped) and let the page's own player logic take over.
        if (saved.parentNode && saved.parentNode.isConnected) {
          if (saved.nextSibling && saved.nextSibling.parentNode === saved.parentNode) {
            saved.parentNode.insertBefore(el, saved.nextSibling);
          } else {
            saved.parentNode.appendChild(el);
          }
        }
      } else {
        // Fallback: just strip our class if we lost the saved record somehow.
        el.classList.remove(FULLSCREEN_CLASS);
      }
    } catch (err) {
      // A failed reinsert must never block cleanup below.
    } finally {
      originalStyles.delete(el);
      document.documentElement.classList.remove(HTML_LOCK_CLASS);
      document.body.classList.remove(BODY_LOCK_CLASS);
      currentFullscreenEl = null;
    }
  }

  // One shared <style> tag holding the html/body scroll-lock rules, so we
  // don't have to touch html/body inline styles (which some sites watch).
  let lockStyleEl = null;
  function injectLockStyleSheet() {
    if (lockStyleEl) return;
    lockStyleEl = document.createElement('style');
    lockStyleEl.id = '__wf-lock-style';
    lockStyleEl.textContent = `
      html.${HTML_LOCK_CLASS}, body.${BODY_LOCK_CLASS} {
        overflow: hidden !important;
      }
    `;
    document.documentElement.appendChild(lockStyleEl);
  }

  // ---- Right-click / hover tracking --------------------------------------

  document.addEventListener(
    'contextmenu',
    (e) => {
      lastRightClickedEl = e.target;
    },
    true
  );

  document.addEventListener(
    'mouseover',
    (e) => {
      const mediaAncestor = e.target.closest ? e.target.closest(MEDIA_SELECTOR) : null;
      if (mediaAncestor) {
        lastHoveredMediaEl = mediaAncestor;
      }
    },
    true
  );

  // Last known pointer position, used during scroll to detect "the video
  // moved out from under a stationary cursor" (no mouse events fire on
  // scroll, so mouseleave alone can't be relied on to hide the ⛶ button).
  let lastMouseX = -1;
  let lastMouseY = -1;
  document.addEventListener(
    'mousemove',
    (e) => {
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
    },
    { capture: true, passive: true }
  );

  // ---- Escape key exits fullscreen ---------------------------------------

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && currentFullscreenEl) {
      exitWindowFullscreen();
    }
  });

  // ---- Message handling from background.js / popup.js ---------------------

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== 'TOGGLE_FULLSCREEN') return;

    // If something is already fullscreened, Esc-equivalent: just exit it,
    // regardless of what's currently under the cursor/menu.
    if (currentFullscreenEl) {
      exitWindowFullscreen();
      return;
    }

    // Prefer the last right-clicked element, then last hovered media
    // element, then fall back to page-wide search. On the very first
    // invocation (script just injected) both are null, so this resolves to
    // the largest valid video on the page — the correct default.
    const startEl = lastRightClickedEl || lastHoveredMediaEl || document.body;
    const target = findTargetElement(startEl);
    toggleWindowFullscreen(target);
  });

  // ---- Floating ⛶ hover button on media elements --------------------------

  const buttonForEl = new WeakMap();

  // Elements whose ⛶ button is currently shown. Scroll/resize reposition
  // work iterates ONLY this set (usually 0 or 1 entries) instead of
  // re-querying the whole document — near-zero work when idle.
  const elsWithVisibleButton = new Set();

  function createButton(el) {
    const btn = document.createElement('button');
    btn.className = BUTTON_CLASS;
    btn.type = 'button';
    btn.textContent = '⛶';
    btn.title = 'FitWindow: fill this window';
    btn.setAttribute('aria-label', 'FitWindow: fill this window');

    Object.assign(btn.style, {
      position: 'fixed',
      zIndex: '2147483647',
      width: '28px',
      height: '28px',
      lineHeight: '28px',
      textAlign: 'center',
      padding: '0',
      margin: '0',
      background: 'rgba(0, 0, 0, 0.6)',
      color: '#fff',
      border: '1px solid rgba(255, 255, 255, 0.4)',
      borderRadius: '4px',
      fontSize: '16px',
      cursor: 'pointer',
      display: 'none',
      opacity: '0',
      transition: 'opacity 0.15s ease',
      boxSizing: 'border-box',
    });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleWindowFullscreen(el);
    });

    // Prevent the button itself from triggering page drag/seek handlers.
    btn.addEventListener('mousedown', (e) => e.stopPropagation());

    document.body.appendChild(btn);
    return btn;
  }

  const BTN_SIZE = 28;
  const BTN_MARGIN = 6;

  // Pin the button to the element's top-right corner using a LIVE rect
  // computed by the caller. Deliberately NOT clamped to the viewport: if
  // the corner scrolls off-screen the button must follow it out, not get
  // pushed back into view detached from the video (that clamping was the
  // drift bug on YouTube watch pages).
  function positionButton(btn, rect) {
    btn.style.top = `${rect.top + BTN_MARGIN}px`;
    btn.style.left = `${rect.right - BTN_SIZE - BTN_MARGIN}px`;
  }

  // Only show the button while its anchor corner is meaningfully on-screen:
  // the element must be big enough that the button sits inside its own rect,
  // and enough of the element must remain in the viewport that a floating
  // corner button makes visual sense.
  function cornerMeaningfullyVisible(rect) {
    const minEdge = BTN_SIZE + 2 * BTN_MARGIN;
    if (rect.width < minEdge || rect.height < minEdge) return false;
    if (rect.bottom < 60 || rect.top > window.innerHeight - 60) return false;
    if (rect.right < 60 || rect.left > window.innerWidth - 60) return false;
    return true;
  }

  function showButtonFor(el) {
    if (!isVisible(el)) return;
    // Don't show the toggle button on the element that's already expanded.
    if (el === currentFullscreenEl) return;

    const rect = el.getBoundingClientRect();
    if (!cornerMeaningfullyVisible(rect)) return;

    let btn = buttonForEl.get(el);
    if (!btn) {
      btn = createButton(el);
      buttonForEl.set(el, btn);
    }
    positionButton(btn, rect);
    btn.style.display = 'block';
    elsWithVisibleButton.add(el);
    // Force reflow so the opacity transition plays.
    void btn.offsetWidth;
    btn.style.opacity = '1';
  }

  // Hard hide: pointer left the element (mouseleave) — fade out and stop
  // tracking it entirely.
  function hideButton(el) {
    const btn = buttonForEl.get(el);
    elsWithVisibleButton.delete(el);
    if (!btn) return;
    btn.style.opacity = '0';
    setTimeout(() => {
      if (btn.style.opacity === '0') btn.style.display = 'none';
    }, 150);
  }

  // Soft hide: the element scrolled (mostly) out of view or out from under
  // the cursor. Hide immediately but KEEP it in the tracked set, so scroll
  // frames keep evaluating it and can re-show the button if the element
  // scrolls back under the still-hovering cursor (mouseenter won't re-fire
  // for a stationary pointer).
  function softHideButton(btn) {
    btn.style.opacity = '0';
    btn.style.display = 'none';
  }

  function softShowButton(btn) {
    btn.style.display = 'block';
    btn.style.opacity = '1';
  }

  function attachHoverHandlers(el) {
    if (el.__wfHoverAttached) return;
    el.__wfHoverAttached = true;

    el.addEventListener('mouseenter', () => showButtonFor(el));
    el.addEventListener('mouseleave', () => hideButton(el));
  }

  function scanForMediaElements(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll(MEDIA_SELECTOR).forEach(attachHoverHandlers);
    if (root.matches && root.matches(MEDIA_SELECTOR)) {
      attachHoverHandlers(root);
    }
  }

  // Initial scan (runs at injection time, so the hover ⛶ button works for
  // everything already on the page the moment the user first invokes us).
  scanForMediaElements(document);

  // ---- Scroll/resize reposition, coalesced into one rAF per frame --------

  let rafScheduled = false;
  function scheduleReposition() {
    // Near-zero work when idle: no tracked buttons -> nothing to do.
    if (elsWithVisibleButton.size === 0) return;
    if (rafScheduled) return;
    rafScheduled = true;
    requestAnimationFrame(repositionFrame);
  }

  function repositionFrame() {
    rafScheduled = false;

    for (const el of elsWithVisibleButton) {
      const btn = buttonForEl.get(el);
      if (!btn) {
        elsWithVisibleButton.delete(el);
        continue;
      }
      // Element torn out of the DOM (SPA navigation) — stop tracking.
      if (!el.isConnected) {
        softHideButton(btn);
        elsWithVisibleButton.delete(el);
        continue;
      }

      // Always measure fresh — never reuse a cached rect; YouTube resizes
      // and shifts the player during scroll.
      const rect = el.getBoundingClientRect();

      // "Is the cursor still over the video?" is answered geometrically
      // (last known pointer position vs the LIVE rect) rather than with
      // elementFromPoint: on players like YouTube the pointer hit-tests to
      // chrome overlays that are siblings of the <video>, which would
      // falsely report "not over the video" while visually it clearly is.
      // lastMouseX < 0 means no mousemove seen yet — don't hide on a guess.
      const cursorStillOver =
        lastMouseX < 0 ||
        (lastMouseX >= rect.left &&
          lastMouseX <= rect.right &&
          lastMouseY >= rect.top &&
          lastMouseY <= rect.bottom);

      if (!cornerMeaningfullyVisible(rect) || !cursorStillOver) {
        softHideButton(btn);
        continue;
      }

      positionButton(btn, rect);
      softShowButton(btn); // re-show if it was soft-hidden earlier
    }
  }

  window.addEventListener('scroll', scheduleReposition, true);
  window.addEventListener('resize', scheduleReposition);

  // ---- Debounced MutationObserver ------------------------------------------
  // Watches for dynamically-added media elements (SPAs like YouTube swap the
  // <video> element when navigating between videos without a page reload),
  // and doubles as the SPA-teardown watchdog for the fullscreened element.
  // Added nodes are batched and processed on a 100ms trailing timeout so
  // rapid mutation bursts (SPA route changes) cost one scan, not hundreds.

  let pendingAddedNodes = new Set();
  let mutationFlushTimer = null;

  function flushPendingMutations() {
    mutationFlushTimer = null;

    const nodes = pendingAddedNodes;
    pendingAddedNodes = new Set();
    for (const node of nodes) {
      // Subtree may have been re-removed during the debounce window.
      if (!node.isConnected) continue;
      scanForMediaElements(node);
    }

    // SPA-teardown safeguard: if the site removed our fullscreened element
    // from the document while it was active, exit cleanly so the page isn't
    // left scroll-locked with dangling state.
    if (currentFullscreenEl && !currentFullscreenEl.isConnected) {
      exitWindowFullscreen();
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          pendingAddedNodes.add(node);
        }
      }
    }

    // Schedule a flush if there's anything to scan, or if we need to verify
    // the fullscreened element survived a removal-only mutation burst.
    if ((pendingAddedNodes.size > 0 || currentFullscreenEl) && mutationFlushTimer === null) {
      mutationFlushTimer = setTimeout(flushPendingMutations, 100);
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
