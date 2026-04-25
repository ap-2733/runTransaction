# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Type-check (noEmit is true — tsc only checks, produces no output)
npx tsc --noEmit

# No build, lint, or test scripts are configured yet
```

## Architecture

This is a single-file TypeScript utility library (`runTransaction.ts`) that wraps IndexedDB transactions using ES6 generators.

**`runTransaction<Names, Args>(db, storeNames, mode, generatorFn, ...args)`**

Takes an `IDBDatabase`, a tuple of store names, a transaction mode, and a generator function. It:
1. Opens an `IDBTransaction` and maps each store name to its `IDBObjectStore`
2. Calls the generator with the stores prepended to any extra `args`
3. Drives the generator forward: each `yield` must produce an `IDBRequest`; on `onsuccess` the request result is passed back via `iterator.next(result)`; on `onerror` the error is thrown into the generator via `iterator.throw()`
4. Resolves the returned Promise on `transaction.oncomplete`, rejects on error or abort

**Type design**: `StoresTuple<Names>` maps a readonly string tuple to a same-length tuple of `IDBObjectStore`, and `TransactionGeneratorFactory` enforces that the generator's leading parameters match those stores — giving end-to-end type safety without runtime overhead.

**Note**: `tsconfig.json` was copied from a Next.js template (includes `next` plugin, JSX, `.next` paths) but this project is a standalone browser utility with no framework dependency.