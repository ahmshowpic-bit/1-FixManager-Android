/** node:fs stub: the Android bundle must never touch the real filesystem — storage goes
 *  through the Capacitor SQLCipher plugin or the Filesystem/share adapters. Throws on use. */
const die = (m: string) => (): never => { throw new Error(`node:fs.${m} is not available in the Android bundle`); };
const fns = ['existsSync','mkdirSync','readFileSync','writeFileSync','readdirSync','statSync','unlinkSync','copyFileSync','renameSync','rmSync','createReadStream','createWriteStream','readSync','openSync','closeSync','fstatSync','lstatSync','appendFileSync'];
const api: Record<string, unknown> = {};
for (const f of fns) api[f] = die(f);
export const existsSync = api.existsSync; export const mkdirSync = api.mkdirSync;
export const readFileSync = api.readFileSync; export const writeFileSync = api.writeFileSync;
export const readdirSync = api.readdirSync; export const statSync = api.statSync;
export const unlinkSync = api.unlinkSync; export const copyFileSync = api.copyFileSync;
export const renameSync = api.renameSync; export const rmSync = api.rmSync;
export const createReadStream = api.createReadStream; export const createWriteStream = api.createWriteStream;
export default api;
