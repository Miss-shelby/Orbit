const { spawnSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const TEMP_DIR = path.join(os.tmpdir(), 'orbit-e2e-test');
const STELLAR_DOCKER_IMAGE = 'stellar/quickstart:latest';
const DB_NAME = 'orbit_e2e_test';
const DB_USER = 'postgres';
const DB_PASSWORD = 'postgres';
const DB_HOST = 'localhost';
const DB_PORT = 5432;

async function ensureDirectories() {
    if (!fs.existsSync(TEMP_DIR)) {
        fs.mkdirSync(TEMP_DIR, { recursive: true });
    }
}

async function startStellarQuickstart() {
    console.log('Starting Stellar quickstart container...');

    return new Promise((resolve, reject) => {
        const container = spawn('docker', [
            'run',
            '-d',
            '--name', 'orbit-stellar-quickstart',
            '-p', '8000:8000',
            '-p', '11626:11626',
            '-p', '21626:21626',
            '-e', 'NETWORK_VARIANT=test',
            '-e', 'RPC_HOST=0.0.0.0',
            STELLAR_DOCKER_IMAGE,
            '--local',
            '--enable-soroban-rpc',
        ]);

        container.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`Failed to start Stellar container: ${code}`));
            } else {
                setTimeout(() => resolve(), 3000);
            }
        });

        container.on('error', reject);
    });
}

async function startPostgres() {
    console.log('Starting Postgres container...');

    return new Promise((resolve, reject) => {
        const container = spawn('docker', [
            'run',
            '-d',
            '--name', 'orbit-postgres-test',
            '-p', `${DB_PORT}:5432`,
            '-e', `POSTGRES_PASSWORD=${DB_PASSWORD}`,
            '-e', `POSTGRES_USER=${DB_USER}`,
            'postgres:16-alpine',
        ]);

        container.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`Failed to start Postgres container: ${code}`));
            } else {
                setTimeout(() => resolve(), 3000);
            }
        });

        container.on('error', reject);
    });
}

async function createDatabase() {
    console.log('Creating test database...');

    const env = {
        ...process.env,
        PGPASSWORD: DB_PASSWORD,
    };

    // Wait for postgres to be ready
    let ready = false;
    for (let i = 0; i < 30; i++) {
        try {
            const result = spawnSync('psql', [
                '-h', DB_HOST,
                '-U', DB_USER,
                '-tc',
                'SELECT 1',
            ], { env, stdio: 'pipe' });

            if (result.status === 0) {
                ready = true;
                break;
            }
        } catch (e) {
            // ignore
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
    }

    if (!ready) {
        throw new Error('Postgres did not become ready in time');
    }

    // Create database
    spawnSync('psql', [
        '-h', DB_HOST,
        '-U', DB_USER,
        '-tc',
        `CREATE DATABASE ${DB_NAME};`,
    ], { env });
}

async function runMigrations() {
    console.log('Running database migrations...');

    const env = {
        ...process.env,
        DATABASE_URL: `postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}`,
    };

    const migrationsDir = path.join(__dirname, '..', 'apps', 'backend', 'migrations');

    // Apply all SQL migrations in order
    const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();

    for (const file of files) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        const upSection = sql.split('-- migrate:up')[1]?.split('-- migrate:down')[0];

        if (upSection) {
            spawnSync('psql', [
                '-h', DB_HOST,
                '-U', DB_USER,
                '-d', DB_NAME,
                '-c', upSection,
            ], { env, stdio: 'pipe' });
        }
    }
}

async function cleanup() {
    console.log('Cleaning up containers...');

    spawnSync('docker', ['rm', '-f', 'orbit-stellar-quickstart']);
    spawnSync('docker', ['rm', '-f', 'orbit-postgres-test']);

    if (fs.existsSync(TEMP_DIR)) {
        fs.rmSync(TEMP_DIR, { recursive: true });
    }
}

async function setup() {
    try {
        await ensureDirectories();
        await startPostgres();
        await createDatabase();
        await runMigrations();
        await startStellarQuickstart();

        console.log('E2E test environment ready!');
        console.log(`Database: postgres://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}`);
        console.log(`Horizon: http://localhost:8000`);
        console.log(`RPC: http://localhost:21626`);

        return {
            database: {
                host: DB_HOST,
                port: DB_PORT,
                user: DB_USER,
                password: DB_PASSWORD,
                database: DB_NAME,
            },
            stellar: {
                horizonUrl: 'http://localhost:8000',
                rpcUrl: 'http://localhost:21626',
            },
        };
    } catch (error) {
        await cleanup();
        throw error;
    }
}

module.exports = { setup, cleanup, TEMP_DIR };
