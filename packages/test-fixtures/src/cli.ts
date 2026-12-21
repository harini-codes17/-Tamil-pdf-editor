import { generateAllFixtures, getDefaultFixturesDir } from './generate';

async function main(): Promise<void> {
  const outDir = getDefaultFixturesDir();
  const written = await generateAllFixtures(outDir);
  const count = Object.keys(written).length;
  console.log(`Generated ${count} synthetic PDF fixtures in ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
