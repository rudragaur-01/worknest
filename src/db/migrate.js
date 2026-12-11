
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';

const { Pool } = pg;

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
});

const migrationsDir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'migrations'
);


async function migrate() {
    const client = await pool.connect();

    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                filename TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ DEFAULT NOW()
            )
        `);

        const { rows } = await client.query(
            'SELECT filename FROM schema_migrations'
        );

        const applied = new Set(rows.map(row => row.filename));

        const files = fs.readdirSync(migrationsDir)
            .filter(file => file.endsWith('.sql'))
            .sort();


        for (const file of files) {
            if (applied.has(file)) {
                console.log(`Skipped: ${file}`);
                continue;
            }

            const sql = fs.readFileSync(
                path.join(migrationsDir, file),
                'utf8'
            );

            await client.query('BEGIN');

            try {
                await client.query(sql);

                await client.query(
                    'INSERT INTO schema_migrations (filename) VALUES ($1)',
                    [file]
                );

                await client.query('COMMIT');

                console.log(`Applied: ${file}`);
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            }
        }

        console.log('All migrations completed.');
    } finally {
        client.release();
        await pool.end();
    }
}

migrate().catch(error => {
    console.error('Migration failed:', error.message);
    process.exitCode = 1;
});
