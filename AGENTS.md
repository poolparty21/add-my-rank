# Add My Rank — project instructions

## Deploying

Pushes to `main` deploy to production automatically. Commit and push normally.

- **Never add `[skip ci]`, `[vercel skip]` or similar to a commit message.** Vercel's git
  integration reads them as "skip the build", so production silently stops updating.
- Skips are handled by `vercel.json` → `ignoreCommand`: a build is skipped only when the
  commit changes nothing that ships (diff limited to `*.md`, `test/`, `dev-server.js`,
  `.gitignore`, `.vercelignore`, `*.log`, `preview-*.png`). Anything else builds, including
  a push that changed no files at all.
- Confirm a deploy landed: `vercel ls add-my-rank --scope lexus-projects` shows a new
  deployment for the pushed commit, then check the live page at
  `https://add-my-rank-seven.vercel.app/`.
- Live project: `add-my-rank` under the `lexus-projects` Vercel team
  (`prj_CTE2y7b3miu8GeQMbpRDuV16osCR`). The old `add-my-rank.vercel.app` domain is on the live
  project as a 301 redirect to `add-my-rank-seven.vercel.app` (the old `moonshoot` project
  that served it was deleted).
- The live project has no Git link yet. Until the repo is linked to it, pushes to `main` do not
  deploy; deploy production from a clean checkout with `npm run deploy` instead.
- `npm run deploy` (scripts/deploy.js) runs the Vercel CLI deploy, checks the live site
  (homepage, `sitemap.xml` and the IndexNow key file must answer HTTP 200), then calls
  `https://add-my-rank-seven.vercel.app/api/indexnow`, which submits every URL in the live
  sitemap to IndexNow. It reads `VERCEL_TOKEN` and `INDEXNOW_TOKEN` from the environment or
  `.env.local` (neither is committed or deployed). If the checks or the notification fail
  after a good deploy, run `node scripts/indexnow.js` by hand and check the site.
- `/api/indexnow` needs `x-indexnow-token` (or `?token=`) when `INDEXNOW_TOKEN` is set in
  Vercel. It also has a 5-minute cooldown per instance.

## Checks before committing

- `npm test`
- `node build-locales.js --check` after editing `i18n.js` or `index.html`
