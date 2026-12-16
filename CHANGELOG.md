# Changelog

## 0.1.1

- The repository moved to the SkuldAI GitHub organization: https://github.com/SkuldAI/test. The package name stays `@skuldai/test`.
- README: the link to the engine now points to https://github.com/SkuldAI/flows.
- Optional peers and dev/test imports moved from `@codeinkit/flows` and `@codeinkit/flows-hoa` to `@skuldai/flows` 4.0.0 and `@skuldai/flows-hoa` 0.2.0. The HOA metadata lookup tries `@skuldai/flows-hoa` first, then `@codeinkit/flows-hoa`, so projects still on the old name keep working.
