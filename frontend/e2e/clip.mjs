// Optional local capture of an already authenticated disposable browser.
// Record only the checkout receipt and top-up, never credentials or network data.
import { writeFile, mkdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { env } from 'node:process';
import { Buffer } from 'node:buffer';

export async function clip(page) {
  if (env.PAYFLOW_RECORD !== '1') return async () => {};
  const directory = 'test-results/clip';
  await mkdir(directory, { recursive: true });
  const session = await page.context().newCDPSession(page);
  const frames = [];
  session.on('Page.screencastFrame', ({ data, sessionId }) => {
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const at = performance.now();
    if (frames.length < 350 && (!frames.length || at - frames.at(-1).at > 100))
      frames.push({ at, data });
  });
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 90 });
  return async (done = false) => {
    await page.waitForTimeout(1700);
    if (!done) return;
    await session.send('Page.stopScreencast');
    await session.detach();
    const end = performance.now();
    const list = [];
    for (const [i, frame] of frames.entries()) {
      await writeFile(directory + '/' + i + '.jpg', Buffer.from(frame.data, 'base64'));
      const length = ((frames[i + 1]?.at ?? end) - frame.at) / 1000;
      list.push('file ' + i + '.jpg', 'duration ' + length);
    }
    list.push('file ' + (frames.length - 1) + '.jpg');
    await writeFile(directory + '/frames.txt', list.join('\n') + '\n');
  };
}
