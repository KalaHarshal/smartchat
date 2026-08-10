const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");

const registerHandlers = require("./handlers");
const logger = require("../config/logger");
const env = require("../config/env");

let io;

// userId -> Set<socketId>
const userSocketMap = new Map();

const initSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: env.CORS_ORIGIN,
      methods: ["GET", "POST"],
      credentials: true,
    },

    transports: ["websocket", "polling"],
  });

  logger.info("Socket.IO initialized");

  // ============================
  // Authentication Middleware
  // ============================

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;

      if (!token) {
        return next(new Error("Authentication token missing"));
      }

      const decoded = jwt.verify(token, env.JWT_SECRET);

      socket.userId = decoded.user.id;

      next();
    } catch (err) {
      logger.warn(
        {
          socketId: socket.id,
        },
        "Socket authentication failed"
      );

      next(new Error("Authentication failed"));
    }
  });

  // ============================
  // Connection
  // ============================

  io.on("connection", (socket) => {
    logger.info(
      {
        socketId: socket.id,
        userId: socket.userId,
      },
      "Client connected"
    );

    if (!userSocketMap.has(socket.userId)) {
      userSocketMap.set(socket.userId, new Set());
    }

    userSocketMap.get(socket.userId).add(socket.id);

    registerHandlers(io, socket, userSocketMap);

    // ============================
    // Disconnect
    // ============================

    socket.on("disconnect", (reason) => {
      const sockets = userSocketMap.get(socket.userId);

      if (sockets) {
        sockets.delete(socket.id);

        if (sockets.size === 0) {
          userSocketMap.delete(socket.userId);
        }
      }

      logger.info(
        {
          socketId: socket.id,
          userId: socket.userId,
          reason,
        },
        "Client disconnected"
      );
    });
  });

  return io;
};

module.exports = {
  initSocket,
};