import { PrismaClient } from '@prisma/client';
const p = new PrismaClient();
const rows = await p.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('organizations','memberships')`;
console.log('new tables:', JSON.stringify(rows));
const cols = await p.$queryRaw`SELECT table_name, column_name FROM information_schema.columns WHERE column_name='orgId' AND table_schema='public'`;
console.log('orgId columns:', cols.map(c => c.table_name).join(', '));
await p.$disconnect();
