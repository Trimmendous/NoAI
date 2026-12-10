import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const source = fileURLToPath(new URL('../src/', import.meta.url));
const destination = fileURLToPath(new URL('../dist/', import.meta.url));
await mkdir(destination, { recursive: true });
for (const item of await readdir(destination)) {
  await rm(`${destination}/${item}`, { recursive: true, force: true });
}
await cp(source, destination, { recursive: true });
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
await writeFile(new URL('../dist/version.json', import.meta.url), JSON.stringify({ version }));
console.log('Noai built → dist/ (native HTML, CSS, and JavaScript; no bundler).');
