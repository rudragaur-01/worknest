import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;

export const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 20,
    ideleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
})