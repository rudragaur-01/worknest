const requiredEnv=['PORT','DATABASE_URL','NODE_ENV','JWT_SECRET'];

for(const key of requiredEnv){
    if(!process.env[key]){
        throw new Error(`Missing required environment variable: ${key}`);
    }
}

const env = {
    PORT: process.env.PORT,
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET
}

export default env;