const { cleanEnv, str, port } = require("envalid");

module.exports = cleanEnv(process.env, {
  PORT: port({ default: 5500 }),

  NODE_ENV: str({ default: "development" }),
  LOG_LEVEL: str({ default: "info" }),

  CORS_ORIGIN: str({ default: "*" }),

  MONGO_URI: str(),
  MONGO_DB_NAME: str(),

  JWT_SECRET: str(),

  OPENAI_API_KEY: str(),
  OPENAI_MODEL: str({ default: "gpt-4o-mini" }),

  EMAIL: str(),
  PASSWORD: str(),

  CLOUDINARY_CLOUD_NAME: str(),
  CLOUDINARY_API_KEY: str(),
  CLOUDINARY_API_SECRET: str(),

  FRONTEND_URL: str(),
});