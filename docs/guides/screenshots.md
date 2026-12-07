# Screenshots

The `screenshots` extension shows what a change does to the pages it reaches: pictures before and after, on the pull request and on the run's page. It fills one slot: `evidence`.

## What it does

- It looks at the files a change touched, and errs toward looking: pages, components, templates a server fills (a `.php` file counts in a `views`, `templates` or `resources` folder), style sheets, the settings of a framework, a build tool, a story book or design tokens, a `package.json` that names a framework or a build tool, and a script, picture or font below a folder that holds any of them. A script of a package of the workspace counts when a package that builds pages needs it. A change that cannot draw a page, such as a server's code alone, runs nothing and says nothing. A page, the settings of a framework, design tokens and a script below a folder of pages always get pictures or a line that says why there are none, such as a project that turns them off or no page or story that shows it; a `tsconfig.json` or a script of a shared package is looked at quietly.
- It finds the pages by itself, in a project of plain files and in one that builds its pages with any framework. No project has to list its pages. One that needs it can [say how](#settings-of-a-project) they are made.
- It opens each page in a browser, on a clean copy of the base commit and on one with the change, and follows the links of the site.
- A page that looks different is shown before and after. A new page is shown as new, and one that is gone as it was.
- A page that lost its picture, because it now answers an error, shows nothing or is not ready in time, is named with the reason.

The pictures show how the pages looked. They do not prove that the change is correct.

### How it finds the pages

It serves the topmost folder over a changed file that holds an `index.html`, and starts from that page and from the changed pages. A change to a page or a stylesheet with no `index.html` over it starts from every page of the repository, nearest the top first. A script, an image or a font counts only below a folder with an `index.html`. When a change is in several folders, the one with most of it is shown.

A change in a folder whose `package.json` builds or serves pages is built first, see [below](#how-it-builds). There, a changed script counts only when the files of a page are beside it, such as a component's template or styles.

### How it builds

Both copies are built in the sandbox, where only the package registries are reachable:

1. It installs with the lockfile nearest over the folder, and the program that wrote it: npm, pnpm, Yarn or Bun. The lockfile is never changed, and a dependency's own scripts run only where the program runs them by itself: what pnpm leaves out is no reason to stop. What the project's own setup steps installed is used as it is.
2. It runs the `build` script, if there is one, and takes the topmost folder the build wrote an `index.html` in. A build that only writes scripts below a page that was there takes that page's folder.
3. When the build makes no page, the first of the scripts `start`, `preview` and `dev` serves the pages, with no network. It is told its port in `PORT`, or says its own address.
4. A package that makes no page, such as a library of a workspace, is tried again from the package around it.

Yarn 2 and later do not run the `prepare` script of the top package when they install, as the others do, so it is run after them.

A site of one page answers every address without an ending, as such a site is served. The same steps work for any framework, because they use only the project's own scripts and what they leave.

### Stories

A package with a `build-storybook` script tells stories. When the change reaches one, its stories are shown and no page is:

1. The imports of the copy's files are read, as they are written, to find the story files that import a changed file, directly or through others. A change to a file that `.storybook` imports reaches every story of that package.
2. The ten nearest story files are taken, the one named as the changed file first.
3. Each copy builds its stories with `build-storybook`, and up to 40 stories of those files are looked at, each alone. Storybook 7 or later is needed.

A story of a package without that script, such as a library beside a separate story package, belongs to the only package that has it.

### How it compares

The base is looked at, then the change, then the base again when a page differs. A page is called changed only when both looks at the base agree. A page that differs between them is named as not compared. Before a page runs, its clock starts at one fixed moment, its random numbers repeat, and reduced motion is asked for. Before its picture, animations are brought to their end and endless ones to their start.

## Before you start

On the host that runs the agent sessions you need:

- Node 24 or later, at a path every session may read.
- A Chromium browser that runs with its own sandbox as an agent user, such as Google Chrome.
- The session launcher with `--no-network`. See [Agent sessions](../operating/self-hosting.md#4-agent-sessions).

Each program runs in a session unit with no network. See [Programs in the sandbox](../concepts/extensions.md#programs-in-the-sandbox).

## Set it up

1. Mount the extension in `edgar.config.ts`:

   ```ts
   import { defineConfig } from '@edgar/core';
   import { screenshots } from '@edgar/extension-screenshots';

   export default defineConfig({
     extensions: [screenshots()],
   });
   ```

2. When a program is elsewhere on your host, name it: `screenshots({ browser: '/usr/bin/chromium' })`.
3. Run `edgar doctor <workspace>` to check the options and the mount.

Every project of the workspace then gets its pictures. No project file changes.

## Settings of a project

A project whose pages cannot be found, built or served as they are can say how, in its own `edgar.toml`. The table is named after the mount's id:

```toml
[extensions.screenshots]
folder = "apps/dashboard"
prepare = "npm ci && npm run build"
serve = "mkdir -p /tmp/data && DATA_DIR=/tmp/data npm start"
pages = ["/", "/settings"]
```

| Key       | Type            | Default | Allowed values                                                         | What it does                                                                                                                                                                                                  |
| --------- | --------------- | ------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled` | boolean         | `true`  | `true`, `false`                                                        | `false` takes no picture of this project; a change that can draw a page says so on its pull request.                                                                                                          |
| `folder`  | string          | `.`     | A folder of the repository; only with `prepare` or `serve`             | Where the two lines run. A change in it uses them; a change outside it is found [as above](#how-it-finds-the-pages).                                                                                          |
| `prepare` | string          | none    | A line of the shell, at most 1,000 characters                          | Runs in place of the install and the `build` script, on both copies, where only the package registries are reachable. Without `serve`, its pages are found [as a build's](#how-it-builds).                    |
| `serve`   | string          | none    | A line of the shell, at most 1,000 characters                          | Serves the pages, in place of what a build made, with no network. It is told its port in `PORT`, or says its own address. Without `prepare`, the package in the folder, if any, is installed and built first. |
| `pages`   | list of strings | `[]`    | At most 20 paths, such as `/settings`, of letters, digits and `._~@/-` | The pages to look at before the ones found, such as one no link leads to. Stories ignore it.                                                                                                                  |

Use `serve` for pages a server draws, such as the templates of a Go or Python program. Where every page asks for a sign-in, `serve` can start the server with a stand-in for it, as the project's tests do; nothing outside the sandbox reaches that server. With either line, no stories are shown for a change in the folder. The lines run in the sandbox, as a [check](../reference/configuration.md#checks-1) does. A run keeps the settings it started with.

`edgar doctor` refuses a key the extension does not know, a value that is not allowed, and a table for a mount that is not there. So does `edgard` when it starts.

## Options

| Option    | Type   | Default                  | Allowed values                              | What it does                    |
| --------- | ------ | ------------------------ | ------------------------------------------- | ------------------------------- |
| `node`    | string | `/usr/bin/node`          | An absolute path, of at most 300 characters | The Node that runs the program. |
| `browser` | string | `/usr/bin/google-chrome` | An absolute path, of at most 300 characters | The browser that draws pages.   |

A program is named by its whole path, so nothing a project leaves behind is run in its place.

## Environment variables

None. The extension reads no environment variables.

## Hosts it reaches

None. A page's own requests to other sites fail, and the section names the files it could not load.

## What it writes back

Nothing itself. EDGAR puts the section on the pull request and keeps the pictures with the run. A picture has a public address no one can guess, as every [evidence](../concepts/extensions.md#evidence) image does.

## Limits

- A review shows the pictures of the pull request it reviews when it posts at once; a review that fixes first takes them once, after its push. A review of a pull request a card run holds takes none, since that run shows its own. A review that fixes first and pushes nothing shows the pictures of the commit it read, or says why when its checkout still holds the fix it did not push. A script of an app whose `package.json` names a framework, such as `src/components/Button.js` in an app with only `react` in its dependencies, counts as drawing a page, at the top of the repository too.
- The pictures are taken again when EDGAR pushes a CI fix, catches the pull request up with its base, or a revision or a review hands its push to the run that opened the pull request, unless the push changed no file the extension looks at: then the pictures stay, and each names the commit it was taken at. After a person's own push, they are those of the commit before it.
- One window, 1280 by 800, in light colours. A picture is the whole page, up to 4000 pixels tall.
- At most 40 pages are looked at, 30 seconds each and 200 seconds for one look, and at most 10 are shown.
- A picture over 3 MiB, or a page with more than 80 KB of text, is not shown.
- A page that does not answer 200, sends the reader to a sign-in, or whose text holds what looks like a credential is not shown. Its name and the reason are. A page that never has a picture, a template that a server fills or one that shows nothing before and after the change, is not named or counted among the pages looked at: one line gives how many there are.
- Text inside frames and pictures is not checked for credentials.
- A page is waited for until it asks for nothing more, 10 seconds at most, and then shown as it is. A stream it keeps open is not waited for.
- A build may take four minutes, and a server one minute to be ready.
- A build that reads a service, a database or a private registry fails, and the section says which step did. The project's own [setup steps](../reference/configuration.md) run first, and can install what the build needs. The project's [`prepare` and `serve`](#settings-of-a-project) can do without it.
- A change to code alone, such as a handler of a server that draws pages, takes no picture: a changed file must be one a page is made of, a script below a folder of pages, or a script of a package that a package of pages needs.
- A `package.json` counts when it names a framework or a build tool, whichever of its lines changed.
- It shares the time all evidence providers have: 20 minutes together. A look that was stopped counts what it left out as not looked at, never as new or gone.
- A change that reaches a story shows stories only. An import through a name that a bundler or `tsconfig.json` maps to another path is followed only when the paths end the same; a change of a configuration file, such as Tailwind's, reaches no story.
- Not yet built: pages behind a sign-in, other window sizes, dark colours, and pages after a click.

## Errors

| Code                                 | When                                                 | Fix                                                                                 |
| ------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `error_screenshots_look_failed`      | The program ended, or was stopped, and left nothing. | Check that `node` and `browser` name programs a session may run. Read EDGAR's log.  |
| `error_screenshots_answer_invalid`   | The program left an answer that is not its own.      | Run the card again. If it happens again, look at what the change does to its pages. |
| `error_screenshots_settings_invalid` | The run keeps settings this version does not take.   | Correct the project's table, then run the card again.                               |

A failure of the sandbox itself has its own code, such as `error_check_refused` for a host that cannot take the network away. Every code is in [Error codes](../reference/errors.md#screenshots-extension). A failure leaves a note on the pull request and never stops it.

## Troubleshooting

- **No section appears.** The change touched no file that can draw a page, or only the settings of a package or its compiler.
- **The section says there is no picture.** The project sets `enabled = false`, or no page or story that shows the change was found: name its `pages`, or its `prepare` and `serve` lines.
- **The section says why there is no picture of a folder.** It names the copy and the step: the program that builds it is not on the host, its packages could not be installed, its `prepare` line or its build failed, nothing makes or serves a page, its server was not ready, or its pages could not be served. EDGAR's log has the line `screenshots program failed` with what the step said.
- **Every page is `not ready in time` or could not be drawn.** The browser does not run as an agent user. EDGAR's log has the line `screenshots program failed` with what it said.
- **A page is named as not compared.** It differs each time it is drawn, so a difference would say nothing.
