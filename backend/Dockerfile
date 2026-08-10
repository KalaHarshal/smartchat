# =====================================
# Stage 1 - Install Dependencies
# =====================================
FROM node:22-alpine AS deps

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies
RUN npm ci --omit=dev

# =====================================
# Stage 2 - Production Image
# =====================================
FROM node:22-alpine

WORKDIR /app

# Set production environment
ENV NODE_ENV=production

# Create non-root user
RUN addgroup -S appgroup && \
    adduser -S appuser -G appgroup

# Copy dependencies
COPY --from=deps /app/node_modules ./node_modules

# Copy application source
COPY . .

# Give ownership to non-root user
RUN chown -R appuser:appgroup /app

# Run application as non-root user
USER appuser

# Backend port
EXPOSE 5500

# Start server
CMD ["node", "index.js"]