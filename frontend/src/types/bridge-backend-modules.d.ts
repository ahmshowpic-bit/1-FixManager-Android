// The blocked screen reads the device's own safety copies directly (the local API is what is stuck), and that pulls the
// bridge's platform module — and through it the shared backend code — into the frontend's typecheck for the first time.
// The SQLite binding is native and only ever reached on the device; its types live in the backend's tree, so the frontend
// only needs to know the module exists.
declare module 'better-sqlite3-multiple-ciphers';
