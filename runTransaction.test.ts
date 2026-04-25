import "fake-indexeddb/auto";
import { runTransaction } from "./runTransaction";

// ─── domain types ───────────────────────────────────────────────────────────

type Account = { id: string; balance: number };
type Order = { id: string; status: string; sku: string; qty: number };
type InventoryItem = { sku: string; stock: number };
type Item = { id: number; name: string };

// ─── helpers ────────────────────────────────────────────────────────────────

function openDB(
  name: string,
  upgrade: (db: IDBDatabase) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name);
    req.onupgradeneeded = () => upgrade(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getRecord<T>(
  db: IDBDatabase,
  store: string,
  key: IDBValidKey
): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = db
      .transaction(store, "readonly")
      .objectStore(store)
      .get(key);
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

// ─── scenario 1: money transfer between accounts ────────────────────────────

describe("money transfer", () => {
  let db: IDBDatabase;

  beforeEach(async () => {
    db = await openDB(`transfer-${Math.random()}`, (d) => {
      d.createObjectStore("accounts", { keyPath: "id" });
    });
    function* seedAccounts(accounts: IDBObjectStore) {
      yield accounts.put({ id: "alice", balance: 500 });
      yield accounts.put({ id: "bob", balance: 200 });
    }
    await runTransaction(db, ["accounts"] as const, "readwrite", seedAccounts);
  });

  it("moves money between accounts atomically", async () => {
    function* transfer(accounts: IDBObjectStore, amount: number) {
      const alice: Account = yield accounts.get("alice");
      const bob: Account = yield accounts.get("bob");
      yield accounts.put({ ...alice, balance: alice.balance - amount });
      yield accounts.put({ ...bob, balance: bob.balance + amount });
    }
    await runTransaction(db, ["accounts"] as const, "readwrite", transfer, 150);

    const alice = await getRecord<Account>(db, "accounts", "alice");
    const bob = await getRecord<Account>(db, "accounts", "bob");
    expect(alice.balance).toBe(350);
    expect(bob.balance).toBe(350);
  });

  it("rejects when the generator throws (e.g. insufficient funds)", async () => {
    function* debitWithCheck(accounts: IDBObjectStore) {
      const alice: Account = yield accounts.get("alice");
      if (alice.balance < 1000) {
        throw new Error("Insufficient funds");
      }
      yield accounts.put({ ...alice, balance: alice.balance - 1000 });
    }
    const transfer = runTransaction(db, ["accounts"] as const, "readwrite", debitWithCheck);

    await expect(transfer).rejects.toThrow("Insufficient funds");

    // balance must be unchanged after the failed transaction
    const alice = await getRecord<Account>(db, "accounts", "alice");
    expect(alice.balance).toBe(500);
  });

  it("passes extra args through to the generator", async () => {
    function* transferBetween(accounts: IDBObjectStore, from: string, to: string, amount: number) {
      const sender: Account = yield accounts.get(from);
      const receiver: Account = yield accounts.get(to);
      yield accounts.put({ ...sender, balance: sender.balance - amount });
      yield accounts.put({ ...receiver, balance: receiver.balance + amount });
    }
    await runTransaction(db, ["accounts"] as const, "readwrite", transferBetween, "alice", "bob", 100);

    const alice = await getRecord<Account>(db, "accounts", "alice");
    expect(alice.balance).toBe(400);
  });
});

// ─── scenario 2: order fulfilment (pay → ship) ──────────────────────────────

describe("order fulfilment", () => {
  let db: IDBDatabase;

  beforeEach(async () => {
    db = await openDB(`orders-${Math.random()}`, (d) => {
      d.createObjectStore("orders", { keyPath: "id" });
      d.createObjectStore("inventory", { keyPath: "sku" });
    });
    function* seedOrderAndInventory(orders: IDBObjectStore, inventory: IDBObjectStore) {
      yield orders.put({ id: "order-1", status: "pending", sku: "widget", qty: 3 });
      yield inventory.put({ sku: "widget", stock: 10 });
    }
    await runTransaction(db, ["orders", "inventory"] as const, "readwrite", seedOrderAndInventory);
  });

  it("marks an order shipped and decrements inventory in one transaction", async () => {
    function* shipOrder(orders: IDBObjectStore, inventory: IDBObjectStore) {
      const order: Order = yield orders.get("order-1");
      const item: InventoryItem = yield inventory.get(order.sku);
      yield orders.put({ ...order, status: "shipped" });
      yield inventory.put({ ...item, stock: item.stock - order.qty });
    }
    await runTransaction(db, ["orders", "inventory"] as const, "readwrite", shipOrder);

    const order = await getRecord<Order>(db, "orders", "order-1");
    const item = await getRecord<InventoryItem>(db, "inventory", "widget");
    expect(order.status).toBe("shipped");
    expect(item.stock).toBe(7);
  });

  it("aborts the whole transaction when stock is insufficient", async () => {
    function* setLowStock(inventory: IDBObjectStore) {
      yield inventory.put({ sku: "widget", stock: 1 });
    }
    await runTransaction(db, ["inventory"] as const, "readwrite", setLowStock);

    function* shipOrderIfInStock(orders: IDBObjectStore, inventory: IDBObjectStore) {
      const order: Order = yield orders.get("order-1");
      const item: InventoryItem = yield inventory.get(order.sku);
      if (item.stock < order.qty) {
        throw new Error("Out of stock");
      }
      yield orders.put({ ...order, status: "shipped" });
      yield inventory.put({ ...item, stock: item.stock - order.qty });
    }
    const fulfil = runTransaction(db, ["orders", "inventory"] as const, "readwrite", shipOrderIfInStock);

    await expect(fulfil).rejects.toThrow("Out of stock");

    const order = await getRecord<Order>(db, "orders", "order-1");
    expect(order.status).toBe("pending");
  });
});

// ─── error handling ──────────────────────────────────────────────────────────

describe("error handling", () => {
  let db: IDBDatabase;

  beforeEach(async () => {
    db = await openDB(`errors-${Math.random()}`, (d) => {
      const store = d.createObjectStore("items", { keyPath: "id" });
      store.createIndex("by_name", "name", { unique: true });
    });
  });

  it("rejects when a request error is not caught by the generator", async () => {
    // inserting a duplicate into a unique index causes a ConstraintError
    function* seedItem(items: IDBObjectStore) {
      yield items.put({ id: 1, name: "duplicate" });
    }
    await runTransaction(db, ["items"] as const, "readwrite", seedItem);

    function* putDuplicate(items: IDBObjectStore) {
      yield items.put({ id: 2, name: "duplicate" }); // violates unique index
    }
    const dupe = runTransaction(db, ["items"] as const, "readwrite", putDuplicate);

    await expect(dupe).rejects.toMatchObject({ name: "ConstraintError" });
  });

  it("allows the generator to catch a request error and recover", async () => {
    function* seedItem(items: IDBObjectStore) {
      yield items.put({ id: 1, name: "existing" });
    }
    await runTransaction(db, ["items"] as const, "readwrite", seedItem);

    let caughtError: unknown;

    function* recoverFromConflict(items: IDBObjectStore) {
      try {
        yield items.put({ id: 2, name: "existing" }); // violates unique index
      } catch (e) {
        caughtError = e;
        // recover: write with a different name
        yield items.put({ id: 2, name: "fallback" });
      }
    }
    await runTransaction(db, ["items"] as const, "readwrite", recoverFromConflict);

    expect((caughtError as DOMException).name).toBe("ConstraintError");
    const item = await getRecord<Item>(db, "items", 2);
    expect(item.name).toBe("fallback");
  });

  it("rejects when the generator re-throws a caught request error", async () => {
    function* seedItem(items: IDBObjectStore) {
      yield items.put({ id: 1, name: "taken" });
    }
    await runTransaction(db, ["items"] as const, "readwrite", seedItem);

    function* rethrowConflict(items: IDBObjectStore) {
      try {
        yield items.put({ id: 2, name: "taken" });
      } catch (e) {
        throw new Error(`Wrapped: ${(e as DOMException).name}`);
      }
    }
    const tx = runTransaction(db, ["items"] as const, "readwrite", rethrowConflict);

    await expect(tx).rejects.toThrow("Wrapped: ConstraintError");
  });
});