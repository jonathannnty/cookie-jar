'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The questions of both pages that load it, the popup and the full page. The popup's:
// "Only this site? Pause here instead." before a protection (Auto-reject banners, Block
// trackers & ads) is turned off on all sites (G7), "Set every category under ...?" before
// a mixed row changes (G2), and which pane's site to pause in split view. Both pages':
// Choose again's offer to reload (CookieJarActions), from the popup's status line and the
// full page's This site card. A modal sheet (#askSheet, in each page's markup before this
// script, in that page's look) with the question and one button for each answer, the
// first of them focused. ask() resolves with the value of the answer chosen, or null when
// the person leaves the question (Escape), or when another question takes its place. Focus
// goes back where it was when the sheet closes. Every string is set with textContent.
const CookieJarAsk = (() => {
  const sheet = document.getElementById('askSheet');
  // The open question: {resolve, opener}, or null.
  let open = null;

  // Closes the sheet, if open, and resolves the open question with value.
  function finish(value) {
    const question = open;
    open = null;
    if (sheet.open) sheet.close();
    if (!question) return;
    if (question.opener && question.opener.isConnected) question.opener.focus();
    question.resolve(value);
  }

  // answers: [{label, value, main, fullLabel}], in order; main marks the answer shown as the
  // main button; fullLabel, when the label is shortened, is the button's accessible name and
  // title.
  function ask(text, answers) {
    finish(null);
    document.getElementById('askText').textContent = text;
    const buttons = answers.map(({ label, value, main, fullLabel }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `btn ${main ? 'btn-save' : 'btn-cancel'}`;
      button.textContent = label;
      if (fullLabel) {
        button.setAttribute('aria-label', fullLabel);
        button.title = fullLabel;
      }
      button.addEventListener('click', () => finish(value));
      return button;
    });
    document.getElementById('askButtons').replaceChildren(...buttons);
    return new Promise((resolve) => {
      open = { resolve, opener: document.activeElement };
      sheet.showModal();
      if (buttons.length) buttons[0].focus();
    });
  }

  // Escape (the dialog's cancel) leaves the question. A close that comes once the sheet
  // shows a new question is the old one's, and changes nothing.
  sheet.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish(null);
  });
  sheet.addEventListener('close', () => {
    if (!sheet.open) finish(null);
  });

  return { ask };
})();
