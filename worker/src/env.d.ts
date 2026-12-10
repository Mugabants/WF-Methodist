// Ambient declarations: .sql files are bundled as text (wrangler "rules"), and AsyncLocalStorage comes from nodejs_compat.
declare module '*.sql' {
  const text: string;
  export default text;
}

declare module 'node:async_hooks' {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, fn: () => R): R;
  }
}
