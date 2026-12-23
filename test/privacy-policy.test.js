// The Privacy Policy has two copies: the published page (docs/privacy.html) and the full
// page's own. They say the same, but for how each reaches us (the last section).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const policyOf = (html) => ({
  effective: html.match(/<p class="legal-effective">([^<]+)<\/p>/)[1],
  sections: [...html.matchAll(/<h3 class="legal-heading">([^<]+)<\/h3>\s*<p class="legal-body">([\s\S]*?)<\/p>/g)].map((m) => [m[1], m[2]]),
});

test('the published and the in-extension Privacy Policy have one effective date and the same sections, but for Contact', () => {
  const published = policyOf(read('docs/privacy.html'));
  const page = read('fullpage/fullpage.html');
  const start = page.indexOf('<section id="section-privacy"');
  const inExtension = policyOf(page.slice(start, page.indexOf('</section>', start)));
  assert.equal(published.sections.length, 10);
  assert.equal(inExtension.effective, published.effective);
  assert.deepEqual(inExtension.sections.slice(0, -1), published.sections.slice(0, -1));
  assert.deepEqual([inExtension.sections.at(-1)[0], published.sections.at(-1)[0]], ['10. Contact', '10. Contact']);
});
