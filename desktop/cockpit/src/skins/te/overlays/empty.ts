// SPDX-License-Identifier: MIT
import { teFirstRunWords } from '../../../strings/te/first-run.js';
import { DOCTOR_COMMAND } from '../../../first-run-guide.js';
import { keyToolNames, localToolNames } from '../../../provider-facts.js';
import { quotaEmpty } from '../../../display/quota-page.js';
import { projectFailure, type Failure } from '../../../display/quota-failure.js';
import type { QuotaRow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function unread(c: TE, selected: QuotaRow, now: number) {
  return renderFailure(projectFailure(c, selected, now));
}

export function renderFailure(f: Failure) {
  const heading = f.update ? '<h2 class="te-update-cause">' : '<h2>';
  const mark = f.asks ? '<span class="te-badge">?</span> ' : '';
  const title = f.cause ? `<span class="te-cause-text">${html(f.label)}</span>` : html(f.label);
  const last = f.last ? `<small>${html(f.last)}</small>` : '';
  const primary = f.action ? `<button type="button" data-primary data-act="${f.action}">${f.button}${f.enter ? ' ⏎' : ''}</button>` : '';
  const details = f.details ? `<button type="button" class="te-outline" data-glass-stop data-act="subscriptions">${f.subscriptions}</button>` : '';
  return `${heading}${mark}${title}${last}</h2>${f.notice ? `<p>${html(f.notice)}</p>` : ''}${f.note ? `<p class="te-muted">${f.note}</p>` : ''}${f.hint ? `<p>${html(f.hint)}</p>` : ''}${primary}${details}`;
}

/** #2030: the approved block for a Mac with no supported tool. */
export function noToolHTML(locale: keyof typeof teFirstRunWords, keyAttributes: string) {
  const words = teFirstRunWords[locale];
  return `<section class="te-empty-state" data-role="te-no-tool" aria-labelledby="te-empty-title">
    <div class="te-empty-intro"><h2 id="te-empty-title" data-role="te-empty">${words.addTool}</h2>
      <p class="te-muted">${words.emptyNone}</p></div>
    <p><span class="te-muted">${words.emptyLocal}</span> ${html(localToolNames(locale).join(words.toolSeparator))}</p>
    <p><span class="te-muted">${words.emptyKey}</span> ${html(keyToolNames(locale).join(words.toolSeparator))}</p>
    <div class="te-empty-actions te-empty-start"><button type="button" data-primary ${keyAttributes}>${words.emptyStart} ⏎</button></div>
    <hr><p class="te-muted">${words.emptyDoctorNone}</p>
    <code>${DOCTOR_COMMAND}</code></section>`;
}

/** The quota empty state the pages share. */
export function emptyState(c: TE) {
  const view = quotaEmpty(c);
  if (view.kind === 'none') return noToolHTML(view.locale, 'data-act="subscriptions"');
  const intro = `<div class="te-empty-intro"><h2 id="te-empty-title" data-role="te-empty">${view.title}</h2>
      ${view.lead ? `<p class="te-muted">${html(view.lead)}</p>` : ''}</div>`;
  if (view.kind === 'empty') return `<section class="te-empty-state" aria-labelledby="te-empty-title">${intro}
    <div class="te-empty-actions te-empty-start"><button type="button" data-primary data-act="subscriptions">${view.button} ⏎</button></div></section>`;
  const connect = view.tools.map((tool, index) => `<button type="button" ${index === 0 ? 'data-primary' : 'class="te-outline"'} data-act="consent-review:${html(tool.id)}">${html(tool.text)}${index === 0 ? ' ⏎' : ''}</button>`).join('');
  return `<section class="te-empty-state" aria-labelledby="te-empty-title">
    ${intro}
    <div class="te-empty-actions">${connect}</div>
    <p class="te-muted">${view.other}</p>
    <div class="te-empty-actions"><button type="button" class="te-outline" data-act="subscriptions" data-general>${view.manage}</button></div>
    <hr><p class="te-muted">${view.doctor}</p>
    <code>${DOCTOR_COMMAND}</code></section>`;
}
