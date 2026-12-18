import { test, expect, extensionUrl, mockSitePage, stubActiveTab } from './fixtures/extension.js';

test.skip(!process.env.LIBRARY_BENCH, 'Opt-in local performance measurement');

test.beforeEach(async ({ serviceWorker }) => {
  const size = Number(process.env.LIBRARY_BENCH);
  await serviceWorker.evaluate(async (count) => {
    const books = Array.from({ length: count }, (_, i) => ({
      id: String(i + 1), title: 'Book ' + (i + 1), sourceSite: 'example.org', status: 'active',
      lastReadChapterUrl: 'https://example.org/' + i + '/9', lastReadChapterLabel: 'Chapter 9',
      updatedAt: new Date().toISOString(),
      chapterHistory: Array.from({ length: 10 }, (_, j) => ({
        url: 'https://example.org/' + i + '/' + j, label: 'Chapter ' + j,
        readAt: new Date(Date.now() - (10 - j) * 86400000).toISOString()
      }))
    }));
    await chrome.storage.local.set({ 'novel-tracker:novels': books });
  }, size);
});

test('measure library interactions in the packaged extension', async ({ context, extensionId }) => {
  const size = Number(process.env.LIBRARY_BENCH);
  const url = extensionUrl(extensionId, 'options.html');
  const page = await context.newPage();
  await page.goto(url);
  await expect(page.locator('#library .card')).toHaveCount(size);
  const bytes = await page.evaluate(() => chrome.storage.local.getBytesInUse());
  const session = await context.newCDPSession(page);
  await session.send('Performance.enable');
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const metrics = async () => Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    await page.reload();
    const initial = await page.evaluate(async (count) => {
      const library = document.querySelector('#library');
      while (library.childElementCount !== count) await new Promise(requestAnimationFrame);
      const layout = () => library.offsetHeight;
      layout();
      const load = performance.now();
      const nodes = library.querySelectorAll('*').length;
      return { load, nodes };
    }, size);
    const before = await metrics();
    const result = await page.evaluate(async () => {
      const library = document.querySelector('#library');
      const layout = () => library.offsetHeight;
      function measure(action) {
        const start = performance.now();
        action();
        layout();
        return performance.now() - start;
      }
      const sort = measure(() => {
        const select = document.querySelector('#sort');
        select.value = select.value === 'title' ? 'updated' : 'title';
        select.dispatchEvent(new Event('change'));
      });
      const search = document.querySelector('#search');
      function filter(value) {
        search.value = value;
        search.dispatchEvent(new Event('input'));
      }
      const narrow = measure(() => filter('Book 1'));
      const matches = library.querySelectorAll('.card').length;
      const clear = measure(() => filter(''));
      library.querySelector('.card-toggle').click();
      layout();
      const details = library.querySelector('details.history');
      const toggled = new Promise(resolve => details.addEventListener('toggle', resolve, { once: true }));
      const start = performance.now();
      details.querySelector('summary').click();
      await toggled;
      layout();
      const history = performance.now() - start;
      if (!details.querySelector('.history-item')) throw new Error('Missing history');
      const edit = measure(() => library.querySelector('[data-action="edit"]').click());
      return { sort, narrow, clear, history, edit, matches };
    });
    expect(result.matches).toBe(Array.from({ length: size }, (_, j) => String(j + 1)).filter(id => id.startsWith('1')).length);
    const after = await metrics();
    result.taskMs = (after.TaskDuration - before.TaskDuration) * 1000;
    result.layoutMs = (after.LayoutDuration - before.LayoutDuration) * 1000;
    samples.push({ ...initial, ...result });
  }
  const median = Object.fromEntries(Object.keys(samples[0]).map(key =>
    [key, +samples.map(row => row[key]).sort((a, b) => a - b)[3].toFixed(2)]));
  console.log(JSON.stringify({ size, bytes, median, samples }));
});

test('measure popup time to recent books and count storage reads', async ({ context, extensionId, serviceWorker }) => {
  const chapter = 'https://www.royalroad.com/fiction/12345/test-fiction/7';
  await mockSitePage(context, chapter, '<title>Test Fiction</title><h1 class="chapter-title">Chapter 7</h1>');
  const site = await context.newPage();
  await site.goto(chapter);
  const page = await context.newPage();
  await stubActiveTab(page, serviceWorker, chapter);
  await page.addInitScript(() => {
    const get = chrome.storage.local.get.bind(chrome.storage.local);
    window.libraryReads = 0;
    chrome.storage.local.get = (...args) => {
      if ([].concat(args[0]).some(key => String(key).startsWith('novel-tracker:novel:'))) window.libraryReads++;
      return get(...args);
    };
  });
  const url = extensionUrl(extensionId, 'popup.html');
  await page.goto(url);
  await expect(page.locator('#continue-list li').first()).toBeAttached();
  await expect(page.locator('#save-button')).toBeEnabled();
  const samples = [];
  for (let i = 0; i < 7; i++) {
    await page.reload();
    samples.push(await page.evaluate(async () => {
      while (!document.querySelector('#continue-list li')) await new Promise(requestAnimationFrame);
      return { ready: performance.now(), reads: window.libraryReads };
    }));
  }
  console.log(JSON.stringify({ popup: samples, median: samples.map(row => row.ready).sort((a, b) => a - b)[3] }));
});

test('measure retained heap and shortcut saves', async ({ context, extensionId, serviceWorker }) => {
  const page = await context.newPage();
  await page.goto(extensionUrl(extensionId, 'options.html'));
  await expect(page.locator('#library .card')).toHaveCount(Number(process.env.LIBRARY_BENCH));
  // Exclude the one-time migration and its storage change notification.
  await page.reload();
  await expect(page.locator('#library .card')).toHaveCount(Number(process.env.LIBRARY_BENCH));
  await page.evaluate(() => Promise.all(document.querySelector('#library')
    .getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
  const session = await context.newCDPSession(page);
  await session.send('HeapProfiler.collectGarbage');
  const heap = await session.send('Runtime.getHeapUsage');
  const dom = await session.send('Memory.getDOMCounters');
  await page.close();

  const chapter = 'https://www.royalroad.com/fiction/12345/test-fiction/7';
  await mockSitePage(context, chapter, '<title>Test Fiction</title><h1 class="chapter-title">Chapter 7</h1>');
  const site = await context.newPage();
  await site.goto(chapter);
  const samples = await serviceWorker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find(item => item.url === url);
    const save = () => globalThis.novelTrackerSaveChapterFromTab(tab);
    const book = await save();
    if (!book?.id) throw new Error('Shortcut failed');
    const times = [];
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const saved = await save();
      if (saved?.id !== book.id) throw new Error('Shortcut created a duplicate');
      times.push(performance.now() - start);
    }
    return times;
  }, chapter);
  console.log(JSON.stringify({ heap, dom, samples, median: [...samples].sort((a, b) => a - b)[3] }));
});
