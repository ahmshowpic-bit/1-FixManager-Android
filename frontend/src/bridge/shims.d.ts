/**
 * Type-only shim for the Android typecheck: core/database/connection.ts (pulled in for its DbCapabilities
 * type, never executed in the WebView) references the desktop driver's types. The real driver is replaced
 * by CapacitorADb at runtime.
 */
declare module 'better-sqlite3-multiple-ciphers' {
  namespace Database {
    interface Database {
      [key: string]: any;
    }
  }
  const Database: any;
  export default Database;
}
