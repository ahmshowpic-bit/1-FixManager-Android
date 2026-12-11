/** Desktop-only native driver stub: never constructed in the Android bundle
 *  (restore/backup paths throw until the Capacitor adapters replace them). */
class Database {
  constructor() { throw new Error('better-sqlite3 is not available in the Android bundle'); }
}
export default Database;
