export default {
  home: '/novels/test-book',
  path: '/novels/test-book/{n}',
  header: '<main><header><a href="/novels/test-book">Test Book</a><p>Chapter {n}</p></header></main>',
  delayed(heading) {
    return `<template>${heading}</template><script>
      setTimeout(() => {
        const template = document.querySelector("template");
        template.replaceWith(template.content);
      }, 750);
    </script>`;
  },
  reader: '<div data-chapter-content>{body}</div>'
};
