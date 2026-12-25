const { PrismaClient } = require('@prisma/client');

// Single shared PrismaClient instance to avoid exhausting Neon connection limits
const globalForPrisma = globalThis;

const prisma =
  globalForPrisma.__footageFlowPrisma ||
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__footageFlowPrisma = prisma;
}

module.exports = prisma;
