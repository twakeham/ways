import { inject } from 'vitest';

// Runs in each test worker before test files are imported, so env-based modules pick these up.
process.env.DATABASE_URL = inject('databaseUrl');
process.env.STORAGE_DRIVER = 'local';
process.env.STORAGE_LOCAL_DIR = inject('storageDir');
process.env.SESSION_SECRET = 'test-secret';
process.env.APP_URL = 'http://test.local';
