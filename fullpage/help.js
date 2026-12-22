'use strict';

// Help (spec 4.7), in two columns: Questions, which open one at a time (details sharing a
// name); Kinds of cookie, one card per kind the classifier uses, saying what it is and
// whether it is kept by default; and Get in touch: Contact us opens the contact form in a
// modal dialog (#contactDialog), Open on GitHub the project, and the legal pages. The form,
// its robot check and its Formspree address are the page's as before. An address naming a
// part (#help/kinds, Statistics' "What these kinds mean") places that part as near the top
// of the card as it can go (placePart); Help lists no parts, so nothing is marked.
const FullPageHelp = (() => {
  const $ = (id) => document.getElementById(id);
  const scroller = document.querySelector('#card-help .card-scroll');
  const dialog = $('contactDialog');

  // ── Kinds of cookie ──
  // Each kind's line, Help's own (not the classifier's longer description).
  const LINES = {
    necessary: 'Sign-in and security.',
    session: 'Gone when you close the browser.',
    authentication: 'Keeps you signed in.',
    tracking: 'Follows you across sites.',
    advertising: 'Picks and measures ads.',
    analytics: 'How people use a site.',
    functional: 'Your choices on a site.',
    'third-party': 'Set by a site other than the one you are on.',
    unknown: 'Purpose not recognised.',
  };
  const DEFAULTS = { always: 'Always kept', kept: 'Kept by default', deleted: 'Deleted by default' };
  // One card per classifier category, in its order: the label, the line, the default.
  function kindCard({ id, label }) {
    const card = make('div', { className: 'kind-card box' },
      make('h3', { textContent: label }),
      make('p', { textContent: LINES[id] }),
      make('p', { className: 'kind-default', textContent: DEFAULTS[CookieJarKinds.byDefault(id)] }));
    card.dataset.kind = id;
    return card;
  }
  $('helpKinds')?.replaceChildren(...Object.values(CookieClassifier.CATEGORIES).map(kindCard));

  // ── Get in touch ──
  // The project on GitHub: the issue form's address up to its /issues/.
  const { ISSUE_URL } = CookieJarReport;
  const github = $('helpGitHub');
  if (github) github.href = ISSUE_URL.slice(0, ISSUE_URL.indexOf('/issues/'));

  // The contact form, a modal: the page behind it is inert, and Escape, × or leaving the
  // section closes it; focus then goes back to what opened it.
  let opener = null;
  function openContact() {
    if (!dialog || dialog.open) return;
    opener = document.activeElement;
    dialog.showModal();
  }
  $('helpContact')?.addEventListener('click', openContact);
  $('contactClose')?.addEventListener('click', () => dialog.close());
  // The browser puts focus back on the opener when the dialog closes; where that did not
  // happen (focus fell to the page), it is put there, if the opener still shows.
  dialog?.addEventListener('close', () => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost && opener?.isConnected && opener.getClientRects().length) opener.focus();
    opener = null;
  });

  // The privacy text's "Contact form" (data-open="contact") opens the form where it is. A
  // modified click is the browser's (its address is #help).
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!event.target.closest?.('a[data-open="contact"]')) return;
    event.preventDefault();
    openContact();
  });

  // ── The contact form ──
  // Send with a field left empty or the robot box unticked sends nothing, says what is
  // missing beside Send (an alert, until the next Send) and puts focus on the first of it.
  const MISSING = 'Fill in every field and tick "I\'m not a robot" first.';
  let recaptchaPassed = false;

  $('recaptchaCheck')?.addEventListener('click', function () {
    recaptchaPassed = !recaptchaPassed;
    this.classList.toggle('checked', recaptchaPassed);
    this.setAttribute('aria-checked', String(recaptchaPassed));
  });

  $('contactForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const form    = $('contactForm');
    const name    = $('cfName')?.value.trim();
    const email   = $('cfEmail')?.value.trim();
    const subject = $('cfSubject')?.value.trim();
    const message = $('cfMessage')?.value.trim();
    const success = $('contactSuccess');
    const submit  = $('contactSubmit');
    const missing = [[name, 'cfName'], [email, 'cfEmail'], [subject, 'cfSubject'], [message, 'cfMessage'], [recaptchaPassed, 'recaptchaCheck']]
      .find(([value]) => !value);
    showMessage('contactMissing', missing ? MISSING : '');
    if (missing) {
      $(missing[1])?.focus();
      return;
    }

    submit.disabled = true;

    try {
      const res = await fetch('https://formspree.io/f/maqklpga', {
        method: 'POST',
        headers: { 'Accept': 'application/json' },
        body: new FormData(form),
      });

      if (res.ok) {
        if (success) success.classList.remove('fp-hidden');
        form.reset();
        recaptchaPassed = false;
        $('recaptchaCheck')?.classList.remove('checked');
        setTimeout(() => {
          if (success) success.classList.add('fp-hidden');
          submit.disabled = false;
        }, 5000);
      } else {
        submit.disabled = false;
        if (success) {
          success.textContent = 'Something went wrong. Please try again.';
          success.classList.remove('fp-hidden');
          setTimeout(() => {
            success.textContent = 'Thanks! Your message has been sent. We\'ll be in touch soon.';
            success.classList.add('fp-hidden');
          }, 4000);
        }
      }
    } catch {
      submit.disabled = false;
    }
  });

  // The popup's "Send privately" (spec 5.10) opens this page with ?panel=contact&report=1:
  // the contact form, with "Broken site report" as the subject and the report the person
  // previewed as the message, taken from the worker once (TAKE_REPORT_DRAFT), then opened;
  // with no draft (none was kept, or it was taken before a reload), the form opens empty, as
  // the old page's did. It opens only while Help is on screen: left before the draft came,
  // Help does not open it over another section. Nothing is sent until the person submits it.
  async function takeReportDraft() {
    const draft = await chrome.runtime.sendMessage({ type: 'TAKE_REPORT_DRAFT' }).catch(() => null);
    if (draft && typeof draft.text === 'string') {
      $('cfSubject').value = 'Broken site report';
      $('cfMessage').value = draft.text;
    }
    if (helpShown) openContact();
  }

  let draftTaken = false;
  let helpShown = false;
  // Leaving the section the form was opened over (Back, say) closes it: a modal left open
  // over a hidden section would leave the page shown inert behind it.
  const closeContact = () => {
    if (dialog?.open) dialog.close();
  };
  FullPageFrame.on('help', {
    show(route) {
      helpShown = true;
      const part = route.part ? $(`part-${route.part}`) : null;
      if (part && scroller) placePart(scroller, part);
      if (route.report && !draftTaken) {
        draftTaken = true;
        takeReportDraft();
      }
    },
    hide() {
      helpShown = false;
      closeContact();
    },
  });
  FullPageFrame.on('privacy', { hide: closeContact });

  return { openContact };
})();
