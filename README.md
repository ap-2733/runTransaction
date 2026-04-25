# runTransaction

A utility for running IndexedDB transactions using generator functions.

## Usage

```ts
import { runTransaction } from "./runTransaction";
```

### `runTransaction(db, storeNames, mode, generatorFn, ...args)`

| Parameter | Type | Description |
|-----------|------|-------------|
| `db` | `IDBDatabase` | An open database connection |
| `storeNames` | `readonly string[]` | Object stores to include in the transaction |
| `mode` | `IDBTransactionMode` | `"readonly"` or `"readwrite"` |
| `generatorFn` | generator function | Receives one `IDBObjectStore` per name, followed by any extra `args` |
| `...args` | any | Extra arguments forwarded to `generatorFn` after the stores |

Returns a `Promise<void>` that resolves when the transaction commits and rejects if it aborts or the generator throws.

### How it works

The generator yields `IDBRequest` objects. Each request is awaited, and its result is sent back into the generator via `next()`, so it becomes the value of the `yield` expression. If a request fails, the error is thrown into the generator via `throw()`, allowing it to be caught with a regular `try/catch`.

```ts
await runTransaction(db, ["accounts"] as const, "readwrite", function* (accounts) {
  const alice: Account = yield accounts.get("alice");
  const bob: Account = yield accounts.get("bob");

  yield accounts.put({ ...alice, balance: alice.balance - 100 });
  yield accounts.put({ ...bob,   balance: bob.balance   + 100 });
});
```

### Extra arguments

Pass additional values after `generatorFn` and declare them as parameters after the stores:

```ts
function* transfer(accounts: IDBObjectStore, from: string, to: string, amount: number) {
  const sender: Account = yield accounts.get(from);
  const receiver: Account = yield accounts.get(to);
  yield accounts.put({ ...sender,   balance: sender.balance   - amount });
  yield accounts.put({ ...receiver, balance: receiver.balance + amount });
}

await runTransaction(db, ["accounts"] as const, "readwrite", transfer, "alice", "bob", 100);
```

### Multiple stores

List all stores in `storeNames`; they arrive as leading parameters in the same order:

```ts
await runTransaction(db, ["orders", "inventory"] as const, "readwrite",
  function* (orders, inventory) {
    const order: Order = yield orders.get("order-1");
    const item: InventoryItem = yield inventory.get(order.sku);

    if (item.stock < order.qty) throw new Error("Out of stock");

    yield orders.put({ ...order, status: "shipped" });
    yield inventory.put({ ...item, stock: item.stock - order.qty });
  }
);
```

### Error handling

If a request fails and the generator does not catch the error, `runTransaction` rejects with it and the transaction is aborted. If the generator catches the error, it can recover by yielding further requests:

```ts
function* upsertUnique(items: IDBObjectStore) {
  try {
    yield items.put({ id: 2, name: "widget" });
  } catch (e) {
    // ConstraintError from a unique-index violation — fall back to a safe name
    yield items.put({ id: 2, name: "widget-2" });
  }
}
```

## Running tests

```sh
npm test
```