import { PrismaClient } from '@prisma/client';
const p = new PrismaClient();
// Check RLS is enabled on key tables
const rows = await p.$queryRaw`
  SELECT tablename, rowsecurity
  FROM pg_tables
  WHERE schemaname='public'
    AND tablename IN ('Category','Ticket','PipelineRun','Decision','notifications','agent_devices')
  ORDER BY tablename
`;
console.log('RLS status:');
for (const r of rows) console.log(`  ${r.tablename}: rowsecurity=${r.rowsecurity}`);

// Check policies exist
const policies = await p.$queryRaw`
  SELECT tablename, policyname FROM pg_policies WHERE schemaname='public'
  ORDER BY tablename, policyname
`;
console.log(`\nPolicies (${policies.length} total):`);
for (const r of policies) console.log(`  ${r.tablename}: ${r.policyname}`);

await p.$disconnect();
