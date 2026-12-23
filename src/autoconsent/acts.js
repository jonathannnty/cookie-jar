// What the engine really did to a page while it answered a banner. Some rules click
// "reject" when the banner has the button, and otherwise only hide the banner (osano,
// cookieyes, webflow and others). The engine reports both alike, so what it does is watched
// here, and its reports say hidOnly when it hid something and nothing answered: no click
// that answers reached an element, and no snippet run in the page (an eval:
// cookie-law-info's, Tealium's) returned true.
// - Clicks go through AutoConsent's domActions, whatever the rule.
// - Hides are read from the page: rules hide through domActions, but Evidon's and
//   TrustArc's own code writes the engine's style element itself (hidingStyle).
const HIDING = /(?:^|[;{\s])(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0*)?)\s*(?:!\s*important\s*)?(?=;|}|$)/i;

const REPORTS = new Set(['optOutResult', 'autoconsentDone']);

// Clicks that only open or change a banner's settings, by the selector the engine gives.
// Whether they lead to a click that answers or not, the rule reports success. One of these
// also says that nothing answered before it: TrustArc tries a hidden "reject" button first,
// and opens the settings only when that did nothing.
export const SETTINGS_CLICKS = new Set([
  '#truste-show-consent', // TrustArc-top
  '#_evidon-option-button', // Evidon
  '.cmpboxbtncustom', '.cmptdchoice > a[aria-checked=true]', // consentmanager.net
  ".alert:has(.accept-cookies) a[href='/account/cookies']", // povr
]);

// Whether the engine's style element hides something in doc.
export const hidingStyle = (doc) => [...doc.querySelectorAll('style#autoconsent-css-rules')].some((style) => HIDING.test(style.textContent));

// actions: the engine's domActions; hides: whether the engine's style hides something now.
export function watchActs(actions, hides) {
  let styled = false; // an element's own style hid it (setStyle, addStyle)
  let answered = false;

  const settings = (selector) => typeof selector === 'string' && SETTINGS_CLICKS.has(selector);
  // waitForThenClick clicks through click, so it needs no watch of its own.
  for (const name of ['click', 'clickElement']) {
    const act = actions[name];
    actions[name] = async function watched(target, ...rest) {
      if (settings(target)) answered = false;
      const reached = await act.call(this, target, ...rest);
      if (reached && !settings(target)) answered = true;
      return reached;
    };
  }
  for (const name of ['setStyle', 'addStyle']) {
    const act = actions[name];
    actions[name] = function watched(selector, css) {
      const reached = act.call(this, selector, css);
      if (reached && HIDING.test(css)) styled = true;
      return reached;
    };
  }

  return {
    // A message from the worker to the engine: optOut starts a new answer, and evalResp is
    // a snippet's result.
    received(message) {
      if (!message) return;
      if (message.type === 'optOut') { styled = false; answered = false; }
      if (message.type === 'evalResp' && message.result) answered = true;
    },
    // A message from the engine to the worker, with hidOnly added to its reports.
    marked: (message) => (REPORTS.has(message.type) && !answered && (styled || hides()) ? { ...message, hidOnly: true } : message),
  };
}
