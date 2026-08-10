require("dotenv").config();
const express = require("express");
const cors = require("cors");
const http = require("http");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const pinoHttp = require("pino-http");

const connectDB = require("./db");
const { initSocket } = require("./socket");
const { startStaleOnlineUsersJob } = require("./jobs/staleOnlineUsers");

const env = require("./config/env");
const logger = require("./config/logger");

const app = express();
const server = http.createServer(app);

const PORT = env.PORT;

// ======================================================
// Middleware
// ======================================================

// HTTP Request Logging
app.use(
  pinoHttp({
    logger,
  })
);

// Security Headers (configured to allow cross-origin assets like Cloudinary images)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

// Response Compression
app.use(compression());

// CORS Configuration
app.use(
  cors({
    origin: env.CORS_ORIGIN,
    credentials: true,
  })
);

// Rate Limiter for Authentication / Sensitive endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30, // Limit each IP to 30 requests per windowMs
  standardHeaders: true,
  legacyHeaders: false,
});

// General API Rate Limiter
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500, // High enough limit so polling/chatting isn't blocked
  standardHeaders: true,
  legacyHeaders: false,
});

app.use(apiLimiter);

// Body Parser
app.use(
  express.urlencoded({
    extended: true,
    limit: "50mb",
  })
);

app.use(
  express.json({
    limit: "50mb",
  })
);

// ======================================================
// Health Check
// ======================================================

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "OK",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
    version: process.env.npm_package_version || "1.0.0",
  });
});

// ======================================================
// Routes
// ======================================================

app.get("/", (req, res) => {
  res.send("🚀 SmartChat Backend is running");
});

app.use("/auth", authLimiter, require("./Routes/auth-routes"));
app.use("/user", require("./Routes/user-routes"));
app.use("/message", require("./Routes/message-routes"));
app.use("/conversation", require("./Routes/conversation-routes"));

// ======================================================
// Socket.IO
// ======================================================

initSocket(server);

// ======================================================
// 404 Handler
// ======================================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

// ======================================================
// Global Error Handler
// ======================================================

app.use((err, req, res, next) => {
  logger.error(
    {
      method: req.method,
      url: req.originalUrl,
      stack: err.stack,
    },
    err.message
  );

  res.status(err.status || 500).json({
    success: false,
    message: err.message || "Internal Server Error",
  });
});

// ======================================================
// Start Server
// ======================================================

const start = async () => {
  try {
    await connectDB();

    server.listen(PORT, () => {
      logger.info(`🚀 SmartChat Backend running on port ${PORT}`);
    });

    startStaleOnlineUsersJob();
  } catch (err) {
    logger.fatal(err, "Failed to start backend");
    process.exit(1);
  }
};

start();

// ======================================================
// Graceful Shutdown
// ======================================================

const shutdown = (signal) => {
  logger.info(`${signal} received. Shutting down gracefully...`);

  server.close(() => {
    logger.info("HTTP server closed.");
    process.exit(0);
  });
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));