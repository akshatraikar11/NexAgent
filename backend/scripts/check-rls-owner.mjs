import { PrismaClient } from '@prisma/client';
const p = new PrismaClient();
const rows = await p.$queryRaw`SELECT current_user, session_user`;
console.log('DB user:', rows[0]);
const owner = await p.$queryRaw`SELECT tableowner FROM pg_tables WHERE tablename='Category' AND schemaname='public'`;
console.log('Category owner:', owner[0]);
// Check if current user = owner (RLS bypassed for owner by default)
await p.$disconnect();
