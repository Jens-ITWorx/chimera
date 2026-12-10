'use strict';
// CH-1923: one plain cause and next step for the failures people actually meet. The technical text is
// kept separately for Details; it is never the headline.
const { L } = require('./localized-message');

const RULES = [
  { code: 'disk-full', test: /ENOSPC|no space left|disk (is )?full|quota exceeded|insufficient (free )?space/i,
    plainEn: 'There is not enough free space.', plainNl: 'Er is niet genoeg vrije ruimte.',
    next: () => L('Free up space on the destination, then choose Retry.', 'Maak ruimte vrij op de bestemming en kies Opnieuw.') },
  { code: 'console-off', test: /CONSOLE_OFFLINE|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|not connected|niet verbonden|offline/i,
    plainEn: 'Your PS5 does not answer.', plainNl: 'Je PS5 antwoordt niet.',
    next: () => L('Turn on your PS5 and check that it is connected, then choose Retry.', 'Zet je PS5 aan en controleer de verbinding, kies dan Opnieuw.') },
  { code: 'connection-lost', test: /ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|connection (was )?(lost|closed|reset)|timed out|verbinding verbroken/i,
    plainEn: 'The connection was lost during the copy.', plainNl: 'De verbinding viel weg tijdens het kopiëren.',
    next: () => L('Check the network, then choose Retry. Finished parts are kept where possible.', 'Controleer het netwerk en kies Opnieuw. Klaar zijnde delen blijven waar mogelijk bewaard.') },
  { code: 'permission', test: /EACCES|EPERM|EROFS|permission denied|read-only|\b550\b|access denied|geen toegang/i,
    plainEn: 'Chimera may not write there.', plainNl: 'Chimera mag daar niet schrijven.',
    next: () => L('Choose another destination or check the folder permissions, then choose Retry.', 'Kies een andere bestemming of controleer de maprechten, kies dan Opnieuw.') },
];

function plainError(error) {
  const technical = String(error?.message || error || '').trim();
  if (!technical) return null;
  const rule = RULES.find(item => item.test.test(`${error?.code || ''} ${technical}`));
  if (!rule) return { code: 'other', plain: L('This did not work.', 'Dit lukte niet.'), next: L('Open Details for the cause, then choose Retry.', 'Open Details voor de oorzaak en kies dan Opnieuw.'), technical };
  return { code: rule.code, plain: L(rule.plainEn, rule.plainNl), next: rule.next(), technical };
}

// Places without a Details view (a notification on the TV) need the cause in both languages, and a
// known cause only: an unknown one says nothing more than "it failed", so the caller keeps its own line.
function knownCause(error) {
  const technical = String(error?.message || error || '').trim();
  const rule = technical && RULES.find(item => item.test.test(`${error?.code || ''} ${technical}`));
  if (!rule) return null;
  return { code: rule.code, en: rule.plainEn, nl: rule.plainNl };
}

module.exports = { plainError, knownCause, PLAIN_ERROR_CODES: RULES.map(rule => rule.code) };
