import { config } from '../config.js';
import { createDatabase } from './database.js';
import { seedDatabase } from './seed.js';

async function main() {
  const db = await createDatabase({
    databaseUrl: config.databaseUrl,
    sqlitePath: config.sqlitePath,
  });
  const res = await seedDatabase(db, config.datasetDir, { force: true });
  console.log(
    `[seed] Seeded ${res.restaurants} restaurants, ${res.dishes} dishes (demoUserCreated=${res.demoUserCreated}) using ${db.dialect}.`,
  );
  await db.close();
}

main().catch((err) => {
  console.error('[seed] Failed:', err);
  process.exit(1);
});
