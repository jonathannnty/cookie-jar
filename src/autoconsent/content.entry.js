// Isolated-world content script. Instantiated with only a sendMessage callback;
// rules + config arrive from the background via the 'initResp' message.
// autoconsent 16+ dropped the `/extra` (EasyList filterlist) build; the main
// entry is the only content-script build now.
import AutoConsent from '@duckduckgo/autoconsent';
import { hidingStyle, watchActs } from './acts.js';

// Set once the engine exists; its constructor sends nothing the watch would mark.
let acts = null;

const consent = new AutoConsent(
  (message) => { chrome.runtime.sendMessage(acts ? acts.marked(message) : message).catch(() => {}); },
  null, // config comes from background initResp
  null, // rules come from background initResp
);
acts = watchActs(consent.domActions, () => hidingStyle(document));

chrome.runtime.onMessage.addListener((message) => {
  acts.received(message);
  return Promise.resolve(consent.receiveMessageCallback(message));
});

// Lets the background detect frame teardown (matches the reference addon).
chrome.runtime.connect({ name: `instance-${consent.id}` });
