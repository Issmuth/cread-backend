/**
 * Decrypts a Backup with the operator's private key (Requirement 39.2; decision I69), for a restore:
 *
 *   npm run backup:decrypt -- <backup.dump.enc> <out.dump> <private-key.pem>
 *   pg_restore --clean --if-exists --no-owner --dbname "$DATABASE_URL" out.dump
 *
 * The private key never goes to the servers; keep it offline, with a second copy somewhere safe.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { decryptBackup } from '../../src/backup/crypto';

const [input, output, keyFile] = process.argv.slice(2);
if (input === undefined || output === undefined || keyFile === undefined) {
  process.stderr.write('usage: npm run backup:decrypt -- <backup.dump.enc> <out.dump> <private-key.pem>\n');
  process.exit(2);
}
writeFileSync(output, decryptBackup(readFileSync(input), readFileSync(keyFile, 'utf8')), { mode: 0o600 });
process.stdout.write(`decrypted to ${output}\n`);
