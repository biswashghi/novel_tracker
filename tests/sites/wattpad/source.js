export default JSON.stringify({ parts: [1, 2].map((n) => ({
  id: 10000 + n, url: `https://www.wattpad.com/1000${n}-chapter-${n}`, title: `Chapter ${n}`
})) });
