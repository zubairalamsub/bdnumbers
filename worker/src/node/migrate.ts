// Apply pg-migrations/*.sql. Run as the database owner, e.g. on the VM:
//   sudo -u postgres DATABASE_URL='postgresql:///bdnumbers?host=/var/run/postgresql' npm run migrate -w worker
import { migrate } from '../storage/migrate';
import { createPool, poolClient } from '../storage/node-pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const pool = createPool(url, 1);
try {
  const applied = await migrate(poolClient(pool));
  console.log(applied.length > 0 ? `applied: ${applied.join(', ')}` : 'up to date');
} finally {
  await pool.end();
}
