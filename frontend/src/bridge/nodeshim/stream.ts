/** node:stream stub — streaming backup import/export is not wired in the Android bundle yet. */
const die = (m: string) => (): never => { throw new Error(`node:stream.${m} is not available in the Android bundle`); };
export const pipeline = die('pipeline');
export const Readable = class {};
export const Writable = class {};
export default { pipeline, Readable, Writable };
