export default [
  {
    site: "Patreon",
    layout: ["[data-tag='post-title']"],
    async locked(page) {
      const preview = page.locator('[data-tag="teaser-post-content"], [data-tag="locked_post_join_button_membership_incentives"]');
      return (await preview.count()) > 0 && !(await page.locator('[data-tag="post-content"]').count());
    },
    novels: [
      {
        url: "https://www.patreon.com/tedsteel/posts/dof-1-6-new-home-167109588",
        title: /^DoF 1\.6 - A New Home/,
        novelHomeUrl: "https://www.patreon.com/tedsteel/posts/dof-1-6-new-home-167109588",
        lastReadChapterLabel: /^DoF 1\.6 - A New Home/
      },
      {
        url: "https://www.patreon.com/tedsteel/posts/dof-1-7-buzzing-167546160",
        title: /^DoF 1\.7 - Buzzing/,
        novelHomeUrl: "https://www.patreon.com/tedsteel/posts/dof-1-7-buzzing-167546160",
        lastReadChapterLabel: /^DoF 1\.7 - Buzzing/
      }
    ]
  }
];
