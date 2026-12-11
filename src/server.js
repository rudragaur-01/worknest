
import 'dotenv/config';
import app from './app.js';
import { pool } from './config/database.js';

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
   
    await pool.query('SELECT 1');

    console.log('PostgreSQL connected successfully!');

   
    app.listen(PORT, () => {
      console.log(`WorkNest server running on port ${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });

  } catch (error) {
    console.error('Failed to start WorkNest:', error.message);
    await pool.end();
    process.exit(1);
  }
};

startServer();
