import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Writes a unique, increasing webOS package version into the built appinfo.
 * LG expects major.minor.revision; the GitHub run number is used as revision
 * so each CI package can be installed over the previous one.
 */
const runNumber = Number.parseInt(process.env.GITHUB_RUN_NUMBER || process.env.WEBOS_BUILD_NUMBER || '0', 10);
const revision = Number.isFinite(runNumber) && runNumber > 0 ? runNumber : 0;
const version = process.env.WEBOS_VERSION?.trim() || `1.0.${revision}`;

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`Invalid webOS version: ${version}`);
}

const appinfoPath = fileURLToPath(new URL('../app/dist-webos/appinfo.json', import.meta.url));
const appinfo = JSON.parse(readFileSync(appinfoPath, 'utf8'));
appinfo.version = version;
writeFileSync(appinfoPath, `${JSON.stringify(appinfo, null, 2)}\n`);
console.log(`Stamped webOS appinfo version ${version}`);
