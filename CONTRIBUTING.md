## Where to post what

| What | Where |
|---|---|
| A feature idea or an improvement | [Discussions → Feature request](https://github.com/Thoemmy/kontama/discussions/new?category=feature-request) |
| A question, or help with setting up | [Discussions → Ask for help](https://github.com/Thoemmy/kontama/discussions/new?category=ask-for-help) |
| A bug | [Issues → Bug report](https://github.com/Thoemmy/kontama/issues/new/choose) |
| A security problem | Privately, as described in [SECURITY.md](./SECURITY.md), never in a public issue |

Issues are for bug reports and **planned work**. When an idea from Discussions is accepted, it becomes an issue with the label `planned` and a link back to the discussion, and pull requests refer to that issue (`Closes #123`).

## Can I create a pull request for Kontama?

Yes or no, it depends on what you will try to do. Since I don't want to waste your time, be sure to **create open a discussion, so we can have a discussion first**. Especially for a large pull request or you don't know if it will be merged or not.

Here are some references:

### ✅ Usually accepted:
- Bug fix
- Security fix
- Adding new language keys: `$t("...")`

### ⚠️ Discussion required:
- Large pull requests
- New features
- A new language: only complete translations are added (see [these instructions](https://github.com/Thoemmy/kontama/blob/master/frontend/src/lang/README.md))

### ❌ Won't be merged:
- Do not pass the auto-test
- Any breaking changes
- Duplicated pull requests
- Buggy
- UI/UX is not close to Kontama
- Modifications or deletions of existing logic without a valid reason.
- Adding functions that is completely out of scope
- Converting existing code into other programming languages
- Unnecessarily large code changes that are hard to review and cause conflicts with other PRs.

The above cases may not cover all possible situations.

The maintainer has the final say. If your pull request does not meet my expectations, I will reject it, no matter how much time you spend on it. Therefore, it is essential to have a discussion beforehand.

I will assign your pull request to a [milestone](https://github.com/Thoemmy/kontama/milestones), if I plan to review and merge it.

Also, please don't rush or ask for an ETA, because I have to understand the pull request, make sure it is no breaking changes and stick to my vision of this project, especially for large pull requests.

## Project Styles

I personally do not like something that requires so many configurations before you can finally start the app.

- Settings should be configurable in the frontend. Environment variables are discouraged, unless it is related to startup such as `KONTAMA_STACKS_DIR`
- Easy to use
- The web UI styling should be consistent and nice
- No native build dependency

## Coding Styles

- 4 spaces indentation
- Follow `.editorconfig`
- Follow ESLint
- Methods and functions should be documented with JSDoc
- `npm run lint`, `npm run check-ts`, `npm run check:rules` and `npm run knip` pass (CI runs them)

## AI Coding Tools

You may use them. [AGENTS.md](./AGENTS.md) holds the rules for every tool and model; most tools read it by themselves, the others need to be pointed to it. You are responsible for what you submit: read it, understand it and test it before you open the pull request.

## Name Conventions

- Javascript/Typescript: camelCaseType
- SQLite: snake_case (Underscore)
- CSS/SCSS: kebab-case (Dash)

## Tools

- [`Node.js`](https://nodejs.org/) >= 22.14.0
- [`git`](https://git-scm.com/)
- IDE that supports [`ESLint`](https://eslint.org/) and EditorConfig (I am using [`IntelliJ IDEA`](https://www.jetbrains.com/idea/))
- A SQLite GUI tool (f.ex. [`SQLite Expert Personal`](https://www.sqliteexpert.com/download.html) or [`DBeaver Community`](https://dbeaver.io/download/))

## Install Dependencies for Development

```bash
npm install
```

## Dev Server

```
npm run dev
```

This starts the frontend dev server and the backend together. See [Development](docs/technical/development.md) for details, and the rest of the [technical documentation](docs/README.md#technical-documentation) for how Kontama works inside.

## Backend Dev Server

It binds to `0.0.0.0:5001` by default.

It is mainly a socket.io app + express.js.

## Frontend Dev Server

It binds to `0.0.0.0:5000` by default. The frontend dev server is used for development only.

For production, it is not used. It will be compiled to `frontend-dist` directory instead.

You can use Vue.js devtools Chrome extension for debugging.

### Build the frontend

```bash
npm run build:frontend
```

## Database Migration

Add a new file to `backend/migrations/`, named by date like the others. It runs at the next start. See [Development](docs/technical/development.md#a-database-change).

## Dependencies

Both frontend and backend share the same package.json. However, the frontend dependencies are eventually not used in the production environment, because it is usually also baked into dist files. So:

- Frontend dependencies = "devDependencies"
    - Examples: vue, chart.js
- Backend dependencies = "dependencies"
    - Examples: socket.io, sqlite3
- Development dependencies = "devDependencies"
    - Examples: eslint, sass

### Update Dependencies

Should only be done by the maintainer.

```bash
npm update
````

It should update the patch release version only.

Patch release = the third digit ([Semantic Versioning](https://semver.org/))

If for security / bug / other reasons, a library must be updated, breaking changes need to be checked by the person proposing the change.

## Translations

Please add **all** the strings which are translatable to `frontend/src/lang/en.json` (If translation keys are omitted, they can not be translated).

Add the German text to `frontend/src/lang/de.json` in the same pull request; see the [translation guide](./frontend/src/lang/README.md).

## Spelling & Grammar

Feel free to correct the grammar in the documentation or code.
My mother language is not English and my grammar is not that great.
