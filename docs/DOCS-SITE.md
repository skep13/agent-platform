# The docs site

`npm run docs` makes a website from the README, the Markdown files in `docs/` and
the READMEs of the library packages, in the folder `docs-site/`. Open
`docs-site/index.html` to read it. It is plain files: search works without a
server, and the pages load nothing from elsewhere.

The build stops when a link or a heading it points at does not exist, or when a
file in `docs/` or a package's README is in neither the menu nor the left-out
list. Both lists are at the top of `apps/web/scripts/build-docs.mjs`. Design and
planning papers for the people working on the project are left out; links to them,
and to other files in the repository, go to the repository named by the
`git clone` line in the README.

A picture from the repository is copied into the site. The build stops when it is
hidden or in a hidden folder, is not a picture file, or is a link to a file outside
the repository.

An SVG can run scripts, so the build reads each one, the site's own icon too, and
stops on anything that is not on a short list, naming the file and the reason:

- UTF-8 text, with at most an XML declaration in front. No DOCTYPE, comments,
  CDATA, processing instructions, or entities other than `&amp;`, `&lt;`, `&gt;`,
  `&quot;` and `&apos;` in text.
- Plain shapes, text, groups, gradients and clip paths, with their usual
  attributes. No prefixes such as `xlink:`, and no `image` or `a`.
- `href` and `url()` only to a part of the same file, such as `#shape`.
- Simple styles: no quotes, comments or backslashes, no functions other than
  colours and transforms, and no `@` rule but
  `@media (prefers-color-scheme: light)` or `dark`.

A drawing program often adds more than this: save as plain SVG, or use a PNG. The
lists are at the top of `apps/web/scripts/svg-check.mjs`.

Raw HTML in a Markdown file is shown as text. The one exception is the logo above
the README's title, which is dropped.

## Publishing it

Nothing publishes the site. When you want it online, build it from the commit you
mean to publish and put the folder on any static web host. It works under a
sub-path, since every link between its pages is relative. Read it first: a public
site shows everything in the menu, the roadmap and plans too.

On your own web server, copy the folder to where the server reads from:

```sh
npm ci
npm run docs
rsync -a --delete docs-site/ you@your-server:/var/www/docs/
```

On Cloudflare Pages, sign in to your own account and upload the folder:

```sh
npm run docs
npx wrangler login
npx wrangler pages deploy docs-site --project-name your-project
```
