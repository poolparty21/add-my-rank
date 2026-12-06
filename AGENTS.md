# Add My Rank — project instructions

## Deploying

Pushes to `main` deploy to production automatically. Commit and push normally.

- **Never add `[skip ci]`, `[vercel skip]` or similar to a commit message.** Vercel's git
  integration reads them as "skip the build", so production silently stops updating.
- Skips are handled by `vercel.json` → `ignoreCommand`: a build is skipped only when the
  commit changes nothing that ships (diff limited to `*.md`, `test/`, `dev-server.js`,
  `.gitignore`, `.vercelignore`, `*.log`, `preview-*.png`). Anything else builds, including
  a push that changed no files at all.
- Confirm a deploy landed: `vercel ls add-my-rank` shows a new deployment for the pushed
  commit, then check the live page at `https://add-my-rank.vercel.app/`.

## Checks before committing

- `npm test`
- `node build-locales.js --check` after editing `i18n.js` or `index.html`
