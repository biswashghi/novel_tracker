import { mockSitePage } from './extension.js';

export const HOME_URL = 'https://www.royalroad.com/fiction/12345/test-fiction';
export const chapterUrl = number => HOME_URL + '/' + number;
export const CHAPTER_URL = chapterUrl(7);
const headings = { 7: 'The New Gateway', 8: 'The Rift Opens', 9: 'Aftermath' };

export function chapterHtml({ cover = false, number = 7 } = {}) {
  const heading = 'Chapter ' + number + ': ' + headings[number];
  return `<!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>${heading}</title>
        <meta property="og:title" content="Test Fiction" />
        ${cover ? '<meta property="og:image" content="https://example.com/cover.jpg" />' : ''}
        <link rel="canonical" href="${HOME_URL}" />
      </head>
      <body>
        <h1 class="fic-title">Test Fiction</h1>
        <h1 class="chapter-title">${heading}</h1>
        <div class="chapter-content"><p>Story content.</p></div>
      </body>
    </html>`;
}

export async function mockChapter(context, options) {
  await mockSitePage(context, CHAPTER_URL, chapterHtml(options));
  const page = await context.newPage();
  await page.goto(CHAPTER_URL);
  return page;
}
