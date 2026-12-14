// Nuxt serializes repeated values as indexes into this array.
export function bookPage(lastPage = 1) {
  const data = [
    { slug: 1, chapters_pagination: 2, volumes: 3 },
    "test-book",
    { last_page: 4, total: 5 },
    [6],
    lastPage,
    3,
    { chapters: 7 },
    [8, 9, 10],
    { id: 11, slug: 12, title: 13, status: 17, is_locked: 18 },
    { id: 14, slug: 15, title: 16, status: 17, is_locked: 18 },
    { is_locked: 19, status: 17 },
    101, "chapter-1", "Chapter 1",
    102, "chapter-2", "Chapter 2",
    "published", false, true
  ];
  return `<script id="__NUXT_DATA__">${JSON.stringify(data)}</script>`;
}

export default bookPage();
