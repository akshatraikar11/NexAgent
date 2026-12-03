/**
 * Sends 3 realistic production errors to Sentry so the incident-response
 * pipeline has real issues to pull. Run once: node scripts/seed-sentry-errors.mjs
 */
import * as Sentry from '@sentry/node';

const DSN = 'https://3313f51601bd32e2f257635cdd2dc8b1@o4511120795238400.ingest.us.sentry.io/4512537461260288';

Sentry.init({ dsn: DSN, tracesSampleRate: 0 });

const errors = [
  { msg: 'Database connection pool exhausted after 30s timeout', tag: 'postgres-primary' },
  { msg: 'Checkout API returning 503 Service Unavailable — upstream payment gateway timeout', tag: 'checkout-service' },
  { msg: 'Unhandled TypeError: Cannot read properties of undefined (reading "userId") in AuthMiddleware', tag: 'auth-service' },
];

for (const e of errors) {
  Sentry.withScope((scope) => {
    scope.setTag('service', e.tag);
    scope.setTag('environment', 'production');
    scope.setLevel('error');
    Sentry.captureException(new Error(e.msg));
  });
  console.log(`Sent: ${e.msg}`);
}

await Sentry.flush(3000);
console.log('Done — check Sentry Issues tab in ~30 seconds');
process.exit(0);
