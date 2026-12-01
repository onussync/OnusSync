// Step 12.02 chat widget browser checks against the built bundle (mocked API).
// Run `npm run build` first. Requires PLAYWRIGHT_MODULE_PATH and CHROMIUM_EXECUTABLE_PATH.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HOST, INSTALLATION_ID, TOKEN_PREFIX, widgetPage } from './widgetFixture.mjs';

const brand = JSON.parse(readFileSync(new URL('../../../packages/branding/branding.json', import.meta.url), 'utf8'));

test('bootstrap on open, send and receive with citations; token never in URLs or console', async (t) => {
  const w = await widgetPage(t);
  assert.equal(w.api.state.sessions.length, 0, 'no session until the visitor opens the chat');

  await w.open();
  await w.log.getByText('Hello! Ask me about the hotel.').waitFor();
  assert.equal(w.api.state.sessions.length, 1);
  assert.equal(w.api.state.sessions[0].installationId, INSTALLATION_ID);
  assert.equal(w.api.state.sessions[0].origin, HOST);
  await w.widget.getByText(brand.attributionText).waitFor();

  await w.send('What are your hours?');
  await w.log.getByText(/We are open 9:00–17:00\./).waitFor();
  await w.log.getByRole('list', { name: 'Sources' }).getByText('Opening hours').waitFor();
  assert.equal(await w.input.inputValue(), '', 'input cleared after sending');

  const token = w.api.state.sessions[0].token;
  const turn = w.api.requestsTo('/turns')[0];
  assert.equal(turn.headers.authorization, `Bearer ${token}`);
  assert.match(turn.headers['idempotency-key'], /^[0-9a-f-]{36}$/);
  assert.equal(turn.headers.cookie, undefined, 'no cookies are sent');
  for (const request of w.api.state.requests) assert.equal(request.url.includes(TOKEN_PREFIX), false, request.url);
  assert.equal(w.consoleLines.some((line) => line.includes(token)), false);
  assert.deepEqual(w.consoleLines, []);
});

test('AI and citation content: HTML stays literal text, safe Markdown renders, unsafe links are dropped', async (t) => {
  const w = await widgetPage(t);
  await w.open();
  await w.send('show me xss');
  const answer = w.log.locator('[data-role="assistant"]').last();
  await answer.getByText('safe bold', { exact: true }).waitFor();
  assert.match(await answer.locator('.osw-text').textContent(), /^<img src=x onerror="window.__pwned=1"><script>window.__pwned=2<\/script> safe bold \[evil\]\(javascript:window.__pwned=4\) docs$/);
  await w.log.getByText('<b onclick="window.__pwned=3">Bold title</b>').waitFor();
  const injected = await w.page.evaluate(() => {
    const root = document.querySelector('onussync-chat-widget').shadowRoot;
    const links = [...root.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel]);
    return {
      img: root.querySelectorAll('img').length, script: root.querySelectorAll('script').length, bold: root.querySelectorAll('b').length,
      strong: [...root.querySelectorAll('strong')].map((el) => el.textContent), links, pwned: window.__pwned ?? null,
    };
  });
  assert.deepEqual(injected, {
    img: 0, script: 0, bold: 0, strong: ['safe bold'],
    links: [['docs', 'https://docs.example/help', '_blank', 'noopener noreferrer nofollow']], pwned: null,
  });
});

test('loading state, server failure with Retry (same Idempotency-Key), and network failure', async (t) => {
  const w = await widgetPage(t);
  await w.open();

  w.api.state.turnDelayMs = 400;
  await w.send('slow question');
  await w.log.getByText('Sunrise Front Desk is typing…').waitFor();
  assert.equal(await w.widget.getByRole('button', { name: 'Send' }).isDisabled(), true);
  assert.equal(await w.input.isEditable(), true, 'typing stays possible while an answer is pending');
  await w.log.getByText('Answer to: slow question').waitFor();
  w.api.state.turnDelayMs = 0;

  w.api.state.failures.push({ method: 'POST', pathSuffix: '/turns', status: 503, code: 'AI_SERVICE_UNAVAILABLE' });
  await w.send('Is breakfast included?');
  const alert = w.widget.getByRole('alert');
  await alert.getByText('Something went wrong. Please try again.').waitFor();
  assert.equal((await alert.textContent()).includes('AI_SERVICE'), false);
  await w.log.getByText('Not sent.').waitFor();
  await alert.getByRole('button', { name: 'Retry' }).click();
  await w.log.getByText('Answer to: Is breakfast included?').waitFor();
  assert.equal(await w.widget.getByRole('alert').count(), 0);
  const keys = w.api.requestsTo('/turns').slice(-2).map((r) => r.headers['idempotency-key']);
  assert.equal(keys[0], keys[1], 'retry reuses the key');

  await w.page.route(`https://api.onussync.test/**`, (route) => route.abort('internetdisconnected'));
  await w.send('offline?');
  await w.widget.getByRole('alert').getByText(/could not reach the chat service/).waitFor();
});

test('keyboard: launcher, focus into the input, Enter vs Shift+Enter, Escape returns focus', async (t) => {
  const w = await widgetPage(t);
  await w.launcher.focus();
  assert.equal(await w.launcher.getAttribute('aria-expanded'), 'false');
  await w.page.keyboard.press('Enter');
  await w.input.waitFor();
  await w.page.waitForFunction(() => document.querySelector('onussync-chat-widget').shadowRoot.activeElement?.id === 'osw-input');
  assert.equal(await w.launcher.getAttribute('aria-expanded'), 'true');
  assert.equal(await w.widget.getByRole('dialog').getAttribute('aria-labelledby'), 'osw-title');

  await w.page.keyboard.type('line one');
  await w.page.keyboard.press('Shift+Enter');
  await w.page.keyboard.type('line two');
  assert.equal(await w.input.inputValue(), 'line one\nline two');
  assert.equal(w.api.requestsTo('/turns').length, 0, 'Shift+Enter does not send');
  await w.page.keyboard.press('Enter');
  await w.log.getByText('Answer to: line one\nline two').waitFor();

  // Every control is reachable by Tab inside the panel.
  await w.page.keyboard.type('x');
  await w.page.keyboard.press('Tab');
  assert.equal(await w.activeInWidget(), 'Send');
  await w.page.keyboard.press('Tab');
  assert.equal(await w.activeInWidget(), 'Talk to a person');

  await w.page.keyboard.press('Escape');
  await w.widget.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await w.activeInWidget(), 'Chat with Sunrise Front Desk', 'focus returns to the launcher');
  assert.equal(await w.launcher.getAttribute('aria-expanded'), 'false');
});

test('style isolation: hostile host CSS does not restyle the widget, and widget CSS does not leak out', async (t) => {
  const w = await widgetPage(t);
  await w.open();
  const inside = await w.page.evaluate(() => {
    const root = document.querySelector('onussync-chat-widget').shadowRoot;
    const style = (selector) => getComputedStyle(root.querySelector(selector));
    const launcher = style('.osw-launcher');
    const title = style('.osw-title');
    return {
      launcherDisplay: launcher.display, launcherBackground: launcher.backgroundColor, launcherColor: launcher.color,
      panelDisplay: style('.osw-panel').display, titleFontSize: title.fontSize, titleFamilyIsSerif: title.fontFamily === 'serif',
      textLetterSpacing: style('.osw-text').letterSpacing, textTransform: style('.osw-text').textTransform,
    };
  });
  assert.deepEqual(inside, {
    launcherDisplay: 'flex', launcherBackground: 'rgb(14, 165, 233)', launcherColor: 'rgb(4, 16, 31)',
    panelDisplay: 'flex', titleFontSize: '16px', titleFamilyIsSerif: false,
    textLetterSpacing: 'normal', textTransform: 'none',
  });

  const outside = await w.page.evaluate(() => ({
    hostButton: getComputedStyle(document.getElementById('host-button')).backgroundColor,
    hostTextWhiteSpace: getComputedStyle(document.getElementById('host-text')).whiteSpace,
    stylesInHead: [...document.head.querySelectorAll('style')].length,
    styleSheets: document.styleSheets.length,
  }));
  assert.deepEqual(outside, { hostButton: 'rgb(0, 255, 0)', hostTextWhiteSpace: 'normal', stylesInHead: 1, styleSheets: 1 });
});

test('consent: exact statement shown before sending; accepting sends that text; booking stays pending staff approval', async (t) => {
  const w = await widgetPage(t, { clock: true });
  await w.open();

  await w.send('please call me tomorrow');
  const prompt = w.widget.getByRole('group', { name: 'Share your contact details?' });
  await prompt.waitFor();
  const shownText = await prompt.getByTestId('consent-text').textContent();
  assert.equal(w.api.requestsTo('/turns').length, 1, 'nothing sent with consent yet');
  assert.equal(await w.page.evaluate(() => document.querySelector('onussync-chat-widget').shadowRoot.activeElement?.className), 'osw-consent', 'focus moves to the consent question');
  await w.page.keyboard.press('Tab');
  assert.equal(await w.activeInWidget(), 'I agree');
  await w.page.keyboard.press('Enter');
  await w.log.getByText('Your contact details were shared with the business.').waitFor();
  const consentTurn = w.api.requestsTo('/turns')[1].body;
  assert.deepEqual(consentTurn, { content: 'please call me tomorrow', consent: { granted: true, consentText: shownText, scope: ['lead_capture'] } });
  await w.page.waitForFunction(() => document.querySelector('onussync-chat-widget').shadowRoot.activeElement?.id === 'osw-input');

  // Declining sends nothing more.
  await w.send('book a room viewing');
  await w.widget.getByRole('group', { name: 'Request this appointment?' }).getByRole('button', { name: 'No thanks' }).click();
  assert.equal(w.api.requestsTo('/turns').length, 3);

  await w.send('book a room viewing');
  const booking = w.widget.getByRole('group', { name: 'Request this appointment?' });
  await booking.getByText(/confirmed only after a staff member approves it/).waitFor();
  await booking.getByRole('button', { name: 'I agree' }).click();
  await w.log.getByText(/Booking request sent\. A staff member will review it/).waitFor();
  await w.widget.getByRole('status').getByText('Your booking request is waiting for staff review.').waitFor();
  assert.equal(await w.widget.getByRole('button', { name: /approve|confirm/i }).count(), 0, 'visitors cannot approve');

  // The staff decision arrives later as an assistant message, picked up by polling.
  w.api.addMessage(w.api.conversation(), 'assistant', 'Your booking is confirmed for 10:00 tomorrow.');
  await w.page.clock.fastForward(10_500);
  await w.log.getByText('Your booking is confirmed for 10:00 tomorrow.').waitFor();
  await w.widget.getByText('Your booking request is waiting for staff review.').waitFor({ state: 'detached' });
});

test('handoff: request a person, write to the team, receive operator replies, unread badge while closed', async (t) => {
  const w = await widgetPage(t, { clock: true });
  await w.open();
  await w.widget.getByRole('button', { name: 'Talk to a person' }).click();
  await w.widget.getByRole('status').getByText(/Waiting for a team member to join\. You can keep writing\./).waitFor();
  assert.equal(await w.widget.getByRole('button', { name: 'Talk to a person' }).count(), 0);
  assert.equal(w.api.requestsTo('/handoff').length, 1);

  await w.send('I need help with my invoice');
  await w.log.getByText('I need help with my invoice').waitFor();
  const message = w.api.requestsTo('/messages')[0];
  assert.deepEqual(message.body, { content: 'I need help with my invoice' });
  assert.match(message.headers['idempotency-key'], /^[0-9a-f-]{36}$/);
  assert.equal(w.api.requestsTo('/turns').length, 0, 'no AI call during a handoff');

  const conversation = w.api.conversation();
  conversation.status = 'human_active';
  w.api.addMessage(conversation, 'operator', 'Hi, this is Priya from the front desk.');
  await w.page.clock.fastForward(4500);
  const reply = w.log.locator('[data-role="operator"]');
  await reply.getByText('Hi, this is Priya from the front desk.').waitFor();
  assert.equal(await reply.locator('.osw-author').textContent(), 'Team member');
  await w.widget.getByRole('status').getByText('You are chatting with a team member.').waitFor();

  await w.widget.getByRole('button', { name: 'Close chat' }).click();
  w.api.addMessage(conversation, 'operator', 'Your invoice has been corrected.');
  await w.page.clock.fastForward(4500);
  await w.launcher.getByText('1').waitFor();
  assert.match(await w.launcher.textContent(), /1 new messages/);
  await w.launcher.click();
  await w.log.getByText('Your invoice has been corrected.').waitFor();
  assert.equal(await w.launcher.locator('.osw-badge').count(), 0);
});

test('session expiry: the widget re-bootstraps once, starts a new conversation, and delivers the message', async (t) => {
  const w = await widgetPage(t);
  await w.open();
  await w.send('first question');
  await w.log.getByText('Answer to: first question').waitFor();

  w.api.state.expiredTokens.add(w.api.state.sessions[0].token);
  await w.send('second question');
  await w.log.getByText('Answer to: second question').waitFor();
  await w.widget.getByText('Your previous chat session expired, so a new conversation has started.').waitFor();
  assert.equal(w.api.state.sessions.length, 2);
  assert.equal(w.api.state.conversations.size, 2);
  assert.equal(await w.log.getByText('Answer to: first question').count(), 0, 'old conversation is no longer accessible');
});

test('the conversation continues across a page navigation in the same tab without a new session', async (t) => {
  const w = await widgetPage(t);
  await w.open();
  await w.send('remember me');
  await w.log.getByText('Answer to: remember me').waitFor();

  await w.page.reload();
  await w.launcher.click();
  await w.log.getByText('Answer to: remember me').waitFor();
  assert.equal(w.api.state.sessions.length, 1);
  assert.equal(w.api.state.conversations.size, 1);
});

test('mobile: the open panel fills a phone-sized viewport and stays usable', async (t) => {
  const w = await widgetPage(t, { viewport: { width: 375, height: 700 } });
  await w.open();
  await w.page.waitForTimeout(250); // let the 140 ms opening animation finish
  const box = await w.widget.getByRole('dialog').boundingBox();
  assert.deepEqual([box.x, box.y, box.width, box.height].map(Math.round), [0, 0, 375, 700]);
  const closeBox = await w.widget.getByRole('button', { name: 'Close chat' }).boundingBox();
  assert.ok(closeBox.width >= 44 && closeBox.height >= 44, 'touch target at least 44px');
  await w.send('hello from my phone');
  await w.log.getByText('Answer to: hello from my phone').waitFor();
});

test('header shows avatar initials and online presence; messages show a time', async (t) => {
  const w = await widgetPage(t);
  await w.open();
  const header = w.widget.locator('.osw-header');
  assert.equal((await header.locator('.osw-avatar').textContent()).trim(), 'SF');
  await header.getByText('Online · replies instantly').waitFor();
  await w.send('first question');
  await w.log.getByText('Answer to: first question').waitFor();
  const times = await w.log.locator('time.osw-time').evaluateAll((items) => items.map((item) => [item.getAttribute('datetime'), item.textContent]));
  assert.ok(times.length >= 2, 'user and assistant messages carry a time');
  for (const [iso, label] of times) {
    assert.ok(!Number.isNaN(Date.parse(iso)), iso);
    assert.match(label, /\d{1,2}[:.]\d{2}/);
  }
});

test('quick replies: default suggestion sends a message and the chips disappear', async (t) => {
  const w = await widgetPage(t);
  await w.open();
  const chips = w.widget.getByRole('group', { name: 'Suggested questions' });
  await chips.getByRole('button', { name: 'What can you help me with?' }).click();
  await w.log.getByText('Answer to: What can you help me with?').waitFor();
  assert.equal(await chips.count(), 0);
  assert.equal(w.api.requestsTo('/turns').length, 1);
});

test('embed options: data-quick-replies and data-accent-color customise the widget; invalid values are ignored', async (t) => {
  const w = await widgetPage(t, { scriptAttributes: ' data-accent-color="#7c3aed" data-quick-replies="Track my order| Return policy |Track my order|"' });
  await w.open();
  const chips = w.widget.getByRole('group', { name: 'Suggested questions' });
  assert.deepEqual(await chips.getByRole('button').allTextContents(), ['Track my order', 'Return policy']);
  const colors = await w.page.evaluate(() => {
    const root = document.querySelector('onussync-chat-widget').shadowRoot;
    const launcher = getComputedStyle(root.querySelector('.osw-launcher'));
    return { background: launcher.backgroundColor, color: launcher.color };
  });
  assert.deepEqual(colors, { background: 'rgb(124, 58, 237)', color: 'rgb(255, 255, 255)' }, 'white text has better contrast on violet');
  await chips.getByRole('button', { name: 'Return policy' }).click();
  await w.log.getByText('Answer to: Return policy').waitFor();

  const fallback = await widgetPage(t, { scriptAttributes: ' data-accent-color="red; background:url(x)" data-quick-replies=""' });
  const launcherBackground = await fallback.page.evaluate(() =>
    getComputedStyle(document.querySelector('onussync-chat-widget').shadowRoot.querySelector('.osw-launcher')).backgroundColor);
  assert.equal(launcherBackground, 'rgb(14, 165, 233)', 'invalid colour falls back to the template accent');
});

test('mobile: the launcher hides while the full-screen chat is open and returns on close', async (t) => {
  const w = await widgetPage(t, { viewport: { width: 375, height: 700 } });
  await w.open();
  assert.equal(await w.launcher.isVisible(), false);
  const sendBox = await w.widget.getByRole('button', { name: 'Send' }).boundingBox();
  assert.ok(sendBox.width >= 44 && sendBox.height >= 44, 'send touch target at least 44px');
  await w.widget.getByRole('button', { name: 'Close chat' }).click();
  await w.launcher.waitFor();
  assert.equal(await w.activeInWidget(), 'Chat with Sunrise Front Desk');
});
