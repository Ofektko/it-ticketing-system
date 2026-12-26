# Contributing

Thanks for taking a look. Bug reports and small, focused pull requests are welcome.

**Before you start**

- For anything bigger than a fix, open an issue first, so we can agree on the direction.
- Check an idea against the three promises in the [README](README.md): anyone can report, it finds the right team by itself, it never disappears.
- Never include real names, phone numbers, building details or screenshots from a working system. Use the demo data.

**Working on the code**

1. Follow [docs/development.md](docs/development.md) to start the local environment.
2. Add or update a test for the behaviour you change.
3. Run `npm run typecheck`, `npm run lint`, `npm run test:unit` and `npm run test:e2e`.
4. Open a pull request that says what changed and why. Screenshots help for visual changes.

**Database changes** go in a new file under `supabase/migrations/`. Never edit a migration that was already released.
New tables need row-level security and explicit grants. The anonymous role gets none.

**Security problems**: please do not open an issue. See [SECURITY.md](SECURITY.md).
