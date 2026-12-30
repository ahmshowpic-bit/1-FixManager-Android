// The bridge's platform module reaches the shared backend code, so the frontend's program follows it there — and the
// native SQLite binding has no types inside the frontend's own tree (the backend config maps them explicitly). This file
// lives outside src on purpose: it is part of the frontend program only, it is never resolved at runtime (tsx and vite
// both resolve the real package), and it declares just the shape the shared code uses.
declare module 'better-sqlite3-multiple-ciphers' {
  namespace Database {
    type Database = any;
  }
  const factory: any;
  export = factory;
}
