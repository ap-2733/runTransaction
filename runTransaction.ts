type StoreName = string;

type StoresTuple<Names extends readonly StoreName[]> = {
    [Index in keyof Names]: IDBObjectStore;
};

type TransactionGenerator = Generator<IDBRequest, void>;

type TransactionGeneratorFactory<
    Names extends readonly StoreName[],
    Args extends unknown[]
> = (...args: [...StoresTuple<Names>, ...Args]) => TransactionGenerator;

export function runTransaction<
    Names extends readonly StoreName[],
    Args extends unknown[]
>(
    db: IDBDatabase,
    storeNames: Names,
    mode: IDBTransactionMode,
    generatorFn: TransactionGeneratorFactory<Names, Args>,
    ...args: Args
): Promise<void> {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(storeNames, mode);

        const stores = storeNames.map((name) =>
            transaction.objectStore(name)
        ) as StoresTuple<Names>;

        function abortAndReject(error: unknown): void {
            try { transaction.abort(); } catch (_) {}
            reject(error);
        }

        let iterator: TransactionGenerator;
        try {
            iterator = generatorFn(...stores, ...args);
        } catch (error) {
            abortAndReject(error);
            return;
        }

        function advanceIterator(
            nextValue?: unknown
        ): IteratorResult<IDBRequest, void> | undefined {
            try {
                return nextValue === undefined
                    ? iterator.next()
                    : iterator.next(nextValue);
            } catch (error) {
                abortAndReject(error);
                return undefined;
            }
        }

        function handleRequest(request: IDBRequest): void {
            request.onsuccess = () => {
                step(request.result);
            };

            request.onerror = (event) => {
                event.preventDefault();
                try {
                    const result = iterator.throw(request.error);
                    if (!result.done) {
                        handleRequest(result.value);
                    }
                } catch (error) {
                    abortAndReject(error);
                }
            };
        }

        function step(nextValue?: unknown): void {
            const result = advanceIterator(nextValue);

            if (!result || result.done) {
                return;
            }

            handleRequest(result.value);
        }

        transaction.oncomplete = () => resolve();

        transaction.onerror = () => {
            if (transaction.error !== null) {
                reject(transaction.error);
            }
        };

        transaction.onabort = () => {
            reject(transaction.error ?? new DOMException('Transaction aborted', 'AbortError'));
        };

        step();
    });
}

