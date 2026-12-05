'use strict';

// User-facing words for each policy reason, action and note (spec section 5.9).
const CookieJarStatus = (() => {
  const TEXTS = {
    'active': () => 'Active here',
    'paused-by-you': (site) => `Paused on ${site}`,
    'auto-page-covered': () => 'Banner handling off here: page looked blocked',
    'auto-page-locked': () => 'Banner handling off here: page could not scroll',
    'signin-page': () => 'Sign-in page: Cookie Jar stays out of the way',
    'local-site': () => 'Local site: Cookie Jar stays out of the way',
    'tab-unknown': () => 'Cookie Jar just updated: waiting for this tab',
    'needs-reload': () => 'Reload this tab to finish updating Cookie Jar',
    // "Active here" only while no other reason shows: beside one, the short form.
    'banners-off-by-you': (_site, others) => (others ? 'Banners left to you on all sites' : 'Active here (banners left to you on all sites)'),
    'cookies-off-by-you': () => 'Trackers are not deleted on any site (your settings)',
    'not-web': () => "Cookie Jar doesn't run on this page",
    'no-access': () => 'Cookie Jar has no access to this page',
  };
  const INCOGNITO_SUFFIXED = new Set(['paused-by-you', 'auto-page-covered', 'auto-page-locked']);

  const LABELS = {
    'something-broken': 'Something broken?',
    'resume': 'Resume',
    'turn-back-on': 'Turn back on',
    'run-on-local-sites': 'Run on local sites',
    'reload-tab': 'Reload this tab',
    'turn-on': 'Turn on',
  };

  // The reason's text. others: other reasons show beside this one.
  function text(reason, { site, incognito, others = false } = {}) {
    const make = TEXTS[reason];
    if (!make) return '';
    return make(site, others) + (incognito && INCOGNITO_SUFFIXED.has(reason) ? ' (this incognito session)' : '');
  }

  function actionLabel(action) {
    return LABELS[action] || '';
  }

  function noteText(note) {
    if (!note) return '';
    if (note.kind === 'left-alone') {
      return note.why === 'typing' ? 'Banner left alone: you were typing'
        : note.why === 'paused' ? 'Banner left alone: you paused this site' : '';
    }
    if (note.kind === 'also-holding') return 'Also holding: ' + note.sites.join(', ');
    if (note.kind === 'incognito-reset') return 'Pauses made in this incognito session were reset when Cookie Jar restarted';
    return '';
  }

  return { text, actionLabel, noteText };
})();
