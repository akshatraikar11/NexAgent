import { PrismaClient } from '@prisma/client';
const p = new PrismaClient();
try {
  await p.$queryRaw`SELECT 1`;
  console.log('DB UP');
  process.exit(0);
} catch (e) {
  console.log('DB DOWN:', e.message.slice(0, 120));
  process.exit(1);
} finally {
  await p.$disconnect();
}
