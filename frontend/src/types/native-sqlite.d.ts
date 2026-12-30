// The bridge's platform module reaches the shared backend code, and the frontend's program follows it there: the native
// SQLite binding then has no types of its own inside the frontend's tree (the backend config maps them explicitly). This
// says only what the code uses — a factory whose instance carries a `Database` type — so the frontend typechecks the same
// code the device runs instead of refusing it.
declare module 'better-sqlite3-multiple-ciphers' {
  namespace Database {
    type Database = any;
  }
  const factory: any;
  export = factory;
}
